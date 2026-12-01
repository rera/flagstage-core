import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@flagstage/db";
import { importRun, site } from "@flagstage/db";
import { sealSecret } from "@flagstage/importer";

import { RUN_STALE_MS } from "@flagstage/importer";

import { QUEUED_STUCK_MS, retryImport } from "./import-retry";
import { testDatabase } from "./test-database";

const SECRET = "a-server-secret-long-enough-for-tests";

async function addRun(
  db: Database,
  siteId: string,
  values: Partial<typeof importRun.$inferInsert> & { status: string },
  age = 0
) {
  const id = randomUUID();
  const createdAt = new Date(Date.now() - age);
  await db.insert(importRun).values({
    id,
    siteId,
    sourceUrl: "https://example.com",
    createdAt,
    updatedAt: createdAt,
    ...values
  });
  return id;
}

describe("retrying an import", () => {
  it("starts a new run from a failed one, reusing its options as stored", async () => {
    const { db, siteId } = await testDatabase();
    const sealed = sealSecret("token-value", SECRET);
    const options = {
      source: "contentful",
      config: { spaceId: "abc" },
      secrets: { accessToken: sealed }
    };
    const previous = await addRun(db, siteId, { status: "failed", error: "boom", options }, 60_000);
    const start = vi.fn().mockResolvedValue(undefined);

    const outcome = await retryImport({ db, siteId, start });

    expect(outcome.ok).toBe(true);
    const runs = await db.select().from(importRun).where(eq(importRun.siteId, siteId));
    const fresh = runs.find((run) => run.status === "queued");
    expect(runs).toHaveLength(2);
    expect(fresh?.options).toEqual({ ...options, captureRun: previous });
    expect(runs.find((run) => run.id === previous)?.options).toEqual({
      source: "contentful",
      config: { spaceId: "abc" }
    });
    expect(fresh?.sourceUrl).toBe("https://example.com");
    expect(start).toHaveBeenCalledWith({
      siteId,
      runId: fresh?.id,
      sourceUrl: "https://example.com",
      source: "contentful"
    });
    const [row] = await db.select().from(site).where(eq(site.id, siteId));
    expect(row?.status).toBe("importing");
  });

  it("continues from the capture the earlier run was continuing, however many retries ago", async () => {
    const { db, siteId } = await testDatabase();
    const first = await addRun(db, siteId, { status: "failed" }, 180_000);
    await addRun(db, siteId, { status: "failed", options: { captureRun: first } }, 60_000);
    const start = vi.fn().mockResolvedValue(undefined);

    const outcome = await retryImport({ db, siteId, start });

    expect(outcome.ok).toBe(true);
    const [fresh] = await db
      .select()
      .from(importRun)
      .where(eq(importRun.id, outcome.ok ? outcome.runId : ""));
    expect(fresh?.options).toMatchObject({ captureRun: first });
  });

  it("refuses while a live run exists, and starts nothing", async () => {
    const { db, siteId } = await testDatabase({ status: "importing" });
    await addRun(db, siteId, { status: "failed" }, 120_000);
    await addRun(db, siteId, { status: "running", taskArn: "arn:task/1" }, 30_000);
    const start = vi.fn();

    expect(await retryImport({ db, siteId, start })).toEqual({ ok: false, reason: "live" });

    expect(start).not.toHaveBeenCalled();
    expect(await db.select().from(importRun).where(eq(importRun.siteId, siteId))).toHaveLength(2);
  });

  it("refuses a recently queued run that has no task yet", async () => {
    const { db, siteId } = await testDatabase({ status: "importing" });
    await addRun(db, siteId, { status: "queued" }, 10_000);
    const start = vi.fn();
    expect(await retryImport({ db, siteId, start })).toEqual({ ok: false, reason: "live" });
    expect(start).not.toHaveBeenCalled();
  });

  it("replaces a run that has been queued with no task for too long", async () => {
    const { db, siteId } = await testDatabase({ status: "importing" });
    const stuck = await addRun(db, siteId, { status: "queued" }, QUEUED_STUCK_MS + 60_000);
    const start = vi.fn().mockResolvedValue(undefined);

    expect((await retryImport({ db, siteId, start })).ok).toBe(true);

    const [old] = await db.select().from(importRun).where(eq(importRun.id, stuck));
    expect(old?.status).toBe("failed");
    expect(start).toHaveBeenCalledOnce();
  });

  it("replaces an in-process run whose row has stopped being written", async () => {
    const { db, siteId } = await testDatabase({ status: "importing" });
    const dead = await addRun(db, siteId, { status: "running" }, RUN_STALE_MS + 60_000);
    const start = vi.fn().mockResolvedValue(undefined);

    expect((await retryImport({ db, siteId, start })).ok).toBe(true);

    const [old] = await db.select().from(importRun).where(eq(importRun.id, dead));
    expect(old?.status).toBe("failed");
    expect(old?.error).toMatch(/stopped responding/);
    expect(start).toHaveBeenCalledOnce();
  });

  it("refuses an in-process run that wrote to its row recently", async () => {
    const { db, siteId } = await testDatabase({ status: "importing" });
    await addRun(db, siteId, { status: "running" }, RUN_STALE_MS + 60_000);
    const beating = await addRun(db, siteId, { status: "running" }, 10_000);
    const start = vi.fn();

    expect(await retryImport({ db, siteId, start })).toEqual({ ok: false, reason: "live" });

    expect(start).not.toHaveBeenCalled();
    const [row] = await db.select().from(importRun).where(eq(importRun.id, beating));
    expect(row?.status).toBe("running");
  });

  it("never replaces a running run that has a task, whatever its row says", async () => {
    const { db, siteId } = await testDatabase({ status: "importing" });
    await addRun(db, siteId, { status: "running", taskArn: "arn:task/1" }, RUN_STALE_MS + 60_000);
    const start = vi.fn();
    expect(await retryImport({ db, siteId, start })).toEqual({ ok: false, reason: "live" });
    expect(start).not.toHaveBeenCalled();
  });

  it("does not retry a site whose latest import did not fail", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    await addRun(db, siteId, { status: "succeeded" });
    const start = vi.fn();
    expect(await retryImport({ db, siteId, start })).toEqual({
      ok: false,
      reason: "unavailable"
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("refuses a source that needs secrets once the earlier run no longer holds them", async () => {
    const { db, siteId } = await testDatabase();
    await addRun(db, siteId, {
      status: "failed",
      options: { source: "contentful", config: { spaceId: "abc" } }
    });
    const start = vi.fn();
    expect(await retryImport({ db, siteId, start })).toEqual({
      ok: false,
      reason: "credentials"
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("marks the site failed when the new import cannot start", async () => {
    const { db, siteId } = await testDatabase();
    await addRun(db, siteId, { status: "failed" });
    const start = vi.fn().mockRejectedValue(new Error("no capacity"));

    expect(await retryImport({ db, siteId, start })).toEqual({ ok: false, reason: "start" });

    const [row] = await db.select().from(site).where(eq(site.id, siteId));
    expect(row?.status).toBe("failed");
    const failed = await db.select().from(importRun).where(eq(importRun.error, "no capacity"));
    expect(failed).toHaveLength(1);
  });

  it("starts only one import when two retries arrive together", async () => {
    const { db, siteId } = await testDatabase();
    await addRun(db, siteId, { status: "failed" }, 60_000);
    const start = vi.fn().mockResolvedValue(undefined);

    const outcomes = await Promise.all([
      retryImport({ db, siteId, start }),
      retryImport({ db, siteId, start })
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(start).toHaveBeenCalledOnce();
  });
});
