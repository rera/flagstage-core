import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import type { Database } from "@flagstage/db";
import * as schema from "@flagstage/db";
import { account, importRun, site } from "@flagstage/db";

import { DEAD_RUN_GRACE_MS, failDeadImportRuns, type ImportTaskState } from "./dead-runs";

async function database() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0014_import_run_task.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
  const db = drizzle(client, { schema }) as unknown as Database;
  const accountId = randomUUID();
  const siteId = randomUUID();
  await db.insert(account).values({ id: accountId, name: "Acme", slug: "acme" });
  await db
    .insert(site)
    .values({ id: siteId, accountId, name: "Docs", slug: "docs", status: "importing" });
  return { db, client, siteId };
}

const long = Date.now() + 10 * DEAD_RUN_GRACE_MS;

async function addRun(
  db: Database,
  siteId: string,
  values: { status: string; taskArn: string | null }
) {
  const id = randomUUID();
  await db.insert(importRun).values({ id, siteId, sourceUrl: "https://example.com", ...values });
  return id;
}

const stopped: ImportTaskState = {
  state: "stopped",
  reason: "Essential container in task exited; OutOfMemoryError: Container killed"
};

describe("failing dead import runs", () => {
  it("fails a running run whose task stopped, with the stop reason, and leaves importing", async () => {
    const { db, client, siteId } = await database();
    try {
      const id = await addRun(db, siteId, { status: "running", taskArn: "arn:task/1" });
      const asked: string[] = [];
      const failed = await failDeadImportRuns({
        db,
        siteId,
        now: long,
        lookup: async (arn) => {
          asked.push(arn);
          return stopped;
        }
      });
      expect(failed).toBe(1);
      expect(asked).toEqual(["arn:task/1"]);
      const [run] = await db.select().from(importRun).where(eq(importRun.id, id));
      expect(run?.status).toBe("failed");
      expect(run?.error).toContain("stopped before the import finished");
      expect(run?.error).toContain("OutOfMemoryError");
      const [row] = await db.select().from(site).where(eq(site.id, siteId));
      expect(row?.status).toBe("failed");
    } finally {
      await client.close();
    }
  });

  it("fails a queued run whose task is gone", async () => {
    const { db, client, siteId } = await database();
    try {
      const id = await addRun(db, siteId, { status: "queued", taskArn: "arn:task/2" });
      await failDeadImportRuns({
        db,
        siteId,
        now: long,
        lookup: async () => ({ state: "missing" })
      });
      const [run] = await db.select().from(importRun).where(eq(importRun.id, id));
      expect(run?.status).toBe("failed");
      expect(run?.error).toMatch(/no longer running/);
    } finally {
      await client.close();
    }
  });

  it("leaves a run alone while its task runs, a lookup fails, or the run is new", async () => {
    const { db, client, siteId } = await database();
    try {
      const running = await addRun(db, siteId, { status: "running", taskArn: "arn:task/3" });
      expect(
        await failDeadImportRuns({
          db,
          siteId,
          now: long,
          lookup: async () => ({ state: "running" })
        })
      ).toBe(0);
      expect(
        await failDeadImportRuns({
          db,
          siteId,
          now: long,
          lookup: async () => {
            throw new Error("throttled");
          }
        })
      ).toBe(0);
      expect(
        await failDeadImportRuns({ db, siteId, lookup: async () => ({ state: "missing" }) })
      ).toBe(0);
      const [run] = await db.select().from(importRun).where(eq(importRun.id, running));
      expect(run?.status).toBe("running");
      const [row] = await db.select().from(site).where(eq(site.id, siteId));
      expect(row?.status).toBe("importing");
    } finally {
      await client.close();
    }
  });

  it("skips runs with no task, and runs that already finished", async () => {
    const { db, client, siteId } = await database();
    try {
      await addRun(db, siteId, { status: "running", taskArn: null });
      await addRun(db, siteId, { status: "preview", taskArn: "arn:task/4" });
      let asked = 0;
      const failed = await failDeadImportRuns({
        db,
        siteId,
        now: long,
        lookup: async () => {
          asked += 1;
          return stopped;
        }
      });
      expect(failed).toBe(0);
      expect(asked).toBe(0);
    } finally {
      await client.close();
    }
  });
});
