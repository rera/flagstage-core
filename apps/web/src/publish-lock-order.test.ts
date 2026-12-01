import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { account, createDb, publishRun, site, type Database } from "@flagstage/db";
import { enqueuePublish, failStalePublishRuns, PUBLISH_STALE_MS } from "@flagstage/publish";
import { MemoryBlobStore } from "@flagstage/storage";

import { deleteSite } from "./site-delete";

/**
 * Two requests that touch the same dead run take their locks in different
 * orders unless every one of them takes the run rows first and the site row
 * second. PGlite has a single connection, so this needs a real server. Point
 * `TEST_DATABASE_URL` at one where the role may create databases. The test makes
 * its own database and drops it. CI does not set it, so the test is skipped there.
 */
const adminUrl = process.env.TEST_DATABASE_URL;
const ROUNDS = 100;

function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

describe.skipIf(!adminUrl)("locking the site and its runs on a real database", () => {
  const name = `lock_order_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let admin: ReturnType<typeof createDb>;
  let scratch: ReturnType<typeof createDb>;
  let db: Database;

  beforeAll(async () => {
    admin = createDb(withDatabase(adminUrl!, "postgres"));
    await admin.pool.query(`create database ${name}`);
    scratch = createDb(withDatabase(adminUrl!, name));
    db = scratch.db;
    const root = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/drizzle");
    for (const file of readdirSync(root)
      .filter((entry) => entry.endsWith(".sql"))
      .sort()) {
      for (const statement of readFileSync(join(root, file), "utf8").split(
        "--> statement-breakpoint"
      )) {
        const query = statement.trim();
        if (query) await scratch.pool.query(query);
      }
    }
  }, 60_000);

  afterAll(async () => {
    await scratch?.pool.end();
    await admin?.pool.query(`drop database if exists ${name} with (force)`);
    await admin?.pool.end();
  });

  /** A first publish whose process died, so reaping the run also settles the site row. */
  async function siteWithDeadRun() {
    const accountId = randomUUID();
    const siteId = randomUUID();
    await db.insert(account).values({ id: accountId, name: "Acme", slug: `acme-${accountId}` });
    await db
      .insert(site)
      .values({ id: siteId, accountId, name: "Docs", slug: siteId, status: "publishing" });
    const dead = new Date(Date.now() - PUBLISH_STALE_MS - 60_000);
    await db.insert(publishRun).values({
      id: randomUUID(),
      siteId,
      kind: "go-live",
      status: "running",
      createdAt: dead,
      updatedAt: dead
    });
    return siteId;
  }

  it("never deadlocks a new publish against a page that reaps the same dead run", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const siteId = await siteWithDeadRun();

      const outcomes = await Promise.all([
        enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" } }),
        failStalePublishRuns(db, siteId),
        failStalePublishRuns(db),
        enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" } })
      ]);

      const runs = await db.select().from(publishRun).where(eq(publishRun.siteId, siteId));
      expect(runs.filter((run) => run.status === "failed")).toHaveLength(1);
      expect(runs.filter((run) => run.status === "queued")).toHaveLength(1);
      expect(outcomes.slice(0, 1)).toEqual([expect.objectContaining({ ok: true })]);
    }
  }, 120_000);

  it("never deadlocks a site delete against a page that reaps the same dead run", async () => {
    const store = new MemoryBlobStore();
    for (let round = 0; round < ROUNDS; round += 1) {
      const siteId = await siteWithDeadRun();

      const [deleted] = await Promise.all([
        deleteSite({ db, store, siteId }),
        failStalePublishRuns(db, siteId),
        failStalePublishRuns(db)
      ]);

      expect(deleted).toEqual({ ok: true, cleanupFailures: 0 });
      expect(await db.select().from(site).where(eq(site.id, siteId))).toHaveLength(0);
    }
  }, 120_000);
});
