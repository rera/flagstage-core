import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";

import { account, publishRun, site, snapshot, type Database } from "@flagstage/db";
import * as schema from "@flagstage/db";

import {
  PUBLISH_INTERRUPTED,
  PUBLISH_STALE_MS,
  PublishFailure,
  activePublishRun,
  createStepRunner,
  displayedSiteStatus,
  enqueuePublish,
  executePublishRun,
  failStalePublishRuns,
  finishPublishRun,
  isStaleGoLive,
  latestPublishRun,
  retryOf,
  type PublishLog
} from "./run";

async function database(status = "preview") {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of readdirSync(root)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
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
  await db.insert(site).values({ id: siteId, accountId, name: "Docs", slug: "docs", status });
  return { db, siteId };
}

function recorder() {
  const lines: Array<{ level: "info" | "warn"; fields: Record<string, unknown>; message: string }> =
    [];
  const log: PublishLog = {
    info: (fields, message) => lines.push({ level: "info", fields, message }),
    warn: (fields, message) => lines.push({ level: "warn", fields, message })
  };
  return { log, lines };
}

/** Moves the site's live pointer, as the switch phase of a first publish does. */
async function switchLive(db: Database, siteId: string) {
  const id = randomUUID();
  await db.insert(snapshot).values({ id, siteId, kind: "import", storagePrefix: `sites/${id}/` });
  await db.update(site).set({ currentSnapshotId: id }).where(eq(site.id, siteId));
}

async function siteStatus(db: Database, siteId: string) {
  const rows = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  return rows[0]?.status;
}

describe("recording a publish", () => {
  it("queues a run, and a first publish puts the site in publishing", async () => {
    const { db, siteId } = await database("preview");

    const queued = await enqueuePublish({
      db,
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
      actorUserId: "user-1"
    });

    expect(queued).toMatchObject({ ok: true, coalesced: false });
    const run = await latestPublishRun(db, siteId);
    expect(run).toMatchObject({
      kind: "go-live",
      status: "queued",
      input: { snapshotId: "snap-1" },
      actorUserId: "user-1"
    });
    expect(await siteStatus(db, siteId)).toBe("publishing");
  });

  it("leaves a live site's status alone while a later publish runs", async () => {
    const { db, siteId } = await database("live");

    await enqueuePublish({ db, siteId, kind: "draft", input: { snapshotId: "snap-2" } });

    expect(await siteStatus(db, siteId)).toBe("live");
  });

  it("coalesces a double click into the run that is already going", async () => {
    const { db, siteId } = await database();
    const first = await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" } });
    const second = await enqueuePublish({
      db,
      siteId,
      kind: "go-live",
      input: { snapshotId: "a" }
    });

    expect(first.ok && second.ok && second.runId === first.runId).toBe(true);
    expect(second).toMatchObject({ ok: true, coalesced: true });
    expect(await db.select().from(publishRun).where(eq(publishRun.siteId, siteId))).toHaveLength(1);
  });

  it("refuses a different publish while one is running", async () => {
    const { db, siteId } = await database("live");
    await enqueuePublish({ db, siteId, kind: "draft", input: { snapshotId: "a" } });

    const other = await enqueuePublish({ db, siteId, kind: "restore", input: { snapshotId: "b" } });
    const sameKindOtherInput = await enqueuePublish({
      db,
      siteId,
      kind: "draft",
      input: { snapshotId: "b" }
    });

    expect(other).toEqual({ ok: false, reason: "busy" });
    expect(sameKindOtherInput).toEqual({ ok: false, reason: "busy" });
  });

  it("lets concurrent requests record only one run", async () => {
    const { db, siteId } = await database("live");

    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () =>
        enqueuePublish({ db, siteId, kind: "draft", input: { snapshotId: "a" } })
      )
    );

    const ids = new Set(outcomes.flatMap((item) => (item.ok ? [item.runId] : [])));
    expect(ids.size).toBe(1);
    expect(outcomes.every((item) => item.ok)).toBe(true);
    expect(outcomes.filter((item) => item.ok && !item.coalesced)).toHaveLength(1);
    expect(await db.select().from(publishRun).where(eq(publishRun.siteId, siteId))).toHaveLength(1);
  });

  it("accepts a new publish once the last one ended", async () => {
    const { db, siteId } = await database("live");
    const first = await enqueuePublish({ db, siteId, kind: "draft", input: { snapshotId: "a" } });
    if (!first.ok) throw new Error("expected a run");
    await finishPublishRun(db, first.runId, { status: "failed", error: "boom" });

    const again = await enqueuePublish({ db, siteId, kind: "draft", input: { snapshotId: "a" } });

    expect(again).toMatchObject({ ok: true, coalesced: false });
    expect(again.ok && again.runId !== first.runId).toBe(true);
  });

  it("lets the table hold only one queued or running run per site, whatever the callers do", async () => {
    const { db, siteId } = await database("live");
    const row = (status: string) => ({ id: randomUUID(), siteId, kind: "draft", status });
    await db.insert(publishRun).values(row("running"));

    await expect(db.insert(publishRun).values(row("queued"))).rejects.toThrow();
    await expect(db.insert(publishRun).values(row("failed"))).resolves.toBeDefined();
    await expect(db.insert(publishRun).values(row("failed"))).resolves.toBeDefined();
  });

  it("refuses a site that does not exist", async () => {
    const { db } = await database();

    expect(await enqueuePublish({ db, siteId: "nope", kind: "draft" })).toEqual({
      ok: false,
      reason: "missing"
    });
  });
});

describe("what Retry runs", () => {
  const failed = { status: "failed", input: { snapshotId: "a" } };

  it("runs the same publish again when it stopped before the host mapping", () => {
    expect(retryOf({ ...failed, kind: "draft", step: "sync-live" })).toEqual({
      kind: "draft",
      input: { snapshotId: "a" }
    });
    expect(retryOf({ ...failed, kind: "go-live", step: null })).toEqual({
      kind: "go-live",
      input: { snapshotId: "a" }
    });
  });

  it("runs only the host mapping when the publish stopped there", () => {
    for (const kind of ["go-live", "draft", "change", "restore", "host-map"]) {
      expect(retryOf({ ...failed, kind, step: "host-map" })).toEqual({
        kind: "host-map",
        input: {}
      });
    }
  });

  it("offers nothing for a run that did not fail or has an unknown kind", () => {
    expect(retryOf(undefined)).toBeUndefined();
    expect(retryOf({ ...failed, status: "blocked", kind: "go-live", step: null })).toBeUndefined();
    expect(retryOf({ ...failed, status: "succeeded", kind: "draft", step: null })).toBeUndefined();
    expect(retryOf({ ...failed, kind: "unknown", step: null })).toBeUndefined();
  });
});

describe("whether a go-live is stale", () => {
  it("is stale only when a different version is live", () => {
    expect(isStaleGoLive(null, "a")).toBe(false);
    expect(isStaleGoLive("a", "a")).toBe(false);
    expect(isStaleGoLive("b", "a")).toBe(true);
    expect(isStaleGoLive("b", undefined)).toBe(true);
  });
});

describe("the status a page shows", () => {
  const running = { status: "running" };

  it("keeps publishing while a run is active", () => {
    expect(displayedSiteStatus({ status: "publishing", currentSnapshotId: null }, running)).toBe(
      "publishing"
    );
  });

  it("settles a site whose run is no longer active", () => {
    const failed = { status: "failed" };
    expect(displayedSiteStatus({ status: "publishing", currentSnapshotId: null }, failed)).toBe(
      "preview"
    );
    expect(displayedSiteStatus({ status: "publishing", currentSnapshotId: "s" }, failed)).toBe(
      "live"
    );
    expect(displayedSiteStatus({ status: "publishing", currentSnapshotId: null }, undefined)).toBe(
      "preview"
    );
  });

  it("leaves every other status alone", () => {
    expect(displayedSiteStatus({ status: "live", currentSnapshotId: "s" }, undefined)).toBe("live");
    expect(displayedSiteStatus({ status: "failed", currentSnapshotId: null }, running)).toBe(
      "failed"
    );
  });
});

describe("a go-live from a stale page", () => {
  it("is refused once the site has published something else", async () => {
    const { db, siteId } = await database("live");
    await switchLive(db, siteId);

    const outcome = await enqueuePublish({
      db,
      siteId,
      kind: "go-live",
      input: { snapshotId: "an-older-import" }
    });

    expect(outcome).toEqual({ ok: false, reason: "live" });
    expect(await db.select().from(publishRun).where(eq(publishRun.siteId, siteId))).toHaveLength(0);
  });

  it("is allowed again for the version that is live, which is how a first publish is retried", async () => {
    const { db, siteId } = await database("live");
    await switchLive(db, siteId);
    const current = (await db.select().from(site).where(eq(site.id, siteId)))[0]?.currentSnapshotId;

    const outcome = await enqueuePublish({
      db,
      siteId,
      kind: "go-live",
      input: { snapshotId: current ?? "" }
    });

    expect(outcome).toMatchObject({ ok: true, coalesced: false });
  });

  it("does not limit the other kinds of publish", async () => {
    const { db, siteId } = await database("live");
    await switchLive(db, siteId);

    const outcome = await enqueuePublish({ db, siteId, kind: "draft", input: { snapshotId: "x" } });

    expect(outcome).toMatchObject({ ok: true });
  });
});

describe("a publish that stopped beating", () => {
  it("allows image startup time but still expires a lost task", async () => {
    vi.stubEnv("PUBLISH_TASK_DEFINITION", "task");
    try {
      const { db, siteId } = await database();
      const now = Date.now();
      await enqueuePublish({ db, siteId, kind: "go-live", now });
      expect(await failStalePublishRuns(db, siteId, now + 3 * 60_000)).toBe(0);
      expect(await failStalePublishRuns(db, siteId, now + 11 * 60_000)).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is failed, and a first publish goes back to its draft", async () => {
    const { db, siteId } = await database("preview");
    const start = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" }, now: start });

    const failed = await failStalePublishRuns(db, siteId);

    expect(failed).toBe(1);
    const run = await latestPublishRun(db, siteId);
    expect(run).toMatchObject({ status: "failed", error: PUBLISH_INTERRUPTED });
    expect(await siteStatus(db, siteId)).toBe("preview");
  });

  it("leaves a first publish that died after the switch live", async () => {
    const { db, siteId } = await database("preview");
    const start = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" }, now: start });
    await switchLive(db, siteId);

    expect(await failStalePublishRuns(db, siteId)).toBe(1);
    expect(await siteStatus(db, siteId)).toBe("live");
  });

  it("is left alone while it is recent", async () => {
    const { db, siteId } = await database("preview");
    await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" } });

    expect(await failStalePublishRuns(db, siteId)).toBe(0);
    expect(await siteStatus(db, siteId)).toBe("publishing");
  });

  it("does not block the next publish", async () => {
    const { db, siteId } = await database("preview");
    const start = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" }, now: start });

    const next = await enqueuePublish({
      db,
      siteId,
      kind: "go-live",
      input: { snapshotId: "a" }
    });

    expect(next).toMatchObject({ ok: true, coalesced: false });
  });

  it("is failed for every site at once when no site is named", async () => {
    const first = await database("preview");
    const stale = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({
      db: first.db,
      siteId: first.siteId,
      kind: "go-live",
      input: { snapshotId: "a" },
      now: stale
    });
    const otherSiteId = randomUUID();
    const [owner] = await first.db.select().from(site).where(eq(site.id, first.siteId));
    await first.db.insert(site).values({
      id: otherSiteId,
      accountId: owner!.accountId,
      name: "Blog",
      slug: "blog",
      status: "preview"
    });
    await enqueuePublish({
      db: first.db,
      siteId: otherSiteId,
      kind: "go-live",
      input: { snapshotId: "b" }
    });

    expect(await failStalePublishRuns(first.db)).toBe(1);

    expect(await siteStatus(first.db, first.siteId)).toBe("preview");
    expect(await siteStatus(first.db, otherSiteId)).toBe("publishing");
  });

  it("changes the runs and their sites in one statement", async () => {
    const { db, siteId } = await database("preview");
    const stale = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" }, now: stale });
    const calls: string[] = [];
    const watched = new Proxy(db, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          calls.push(String(property));
          return value.apply(target, args);
        };
      }
    }) as Database;

    expect(await failStalePublishRuns(watched, siteId)).toBe(1);

    expect(calls).toEqual(["execute"]);
    expect(await siteStatus(db, siteId)).toBe("preview");
  });

  it("never leaves a site publishing next to the run that was failed, however many reap at once", async () => {
    const { db, siteId } = await database("preview");
    const stale = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" }, now: stale });
    const loaded = (await db.select().from(site).where(eq(site.id, siteId)))[0]!;

    // The layout, the overview, and the editor each reap while rendering the same view.
    const counts = await Promise.all([
      failStalePublishRuns(db),
      failStalePublishRuns(db, siteId),
      failStalePublishRuns(db, siteId)
    ]);

    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await latestPublishRun(db, siteId)).toMatchObject({ status: "failed" });
    expect(await siteStatus(db, siteId)).toBe("preview");
    // A page that read the site before the reap, and whose own reap failed nothing, still shows
    // the settled status.
    expect(loaded.status).toBe("publishing");
    expect(displayedSiteStatus(loaded, await latestPublishRun(db, siteId))).toBe("preview");
  });

  it("is not reported as active", async () => {
    const { db, siteId } = await database("live");
    const stale = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({ db, siteId, kind: "draft", input: {}, now: stale });
    expect(await activePublishRun(db, siteId)).toBeUndefined();

    await enqueuePublish({ db, siteId, kind: "draft", input: {} });
    expect(await activePublishRun(db, siteId)).toMatchObject({ kind: "draft", status: "queued" });
  });

  it("lets the next first publish hold the site and put it live", async () => {
    const { db, siteId } = await database("preview");
    const start = Date.now() - PUBLISH_STALE_MS - 1000;
    await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" }, now: start });
    expect(await siteStatus(db, siteId)).toBe("publishing");

    const next = await enqueuePublish({ db, siteId, kind: "go-live", input: { snapshotId: "a" } });
    if (!next.ok) throw new Error("expected a run");

    expect(await siteStatus(db, siteId)).toBe("publishing");
    await finishPublishRun(db, next.runId, { status: "succeeded" });
    expect(await siteStatus(db, siteId)).toBe("live");
  });
});

describe("running a publish", () => {
  it("records the phases and ends the site live", async () => {
    const { db, siteId } = await database("preview");
    const queued = await enqueuePublish({ db, siteId, kind: "go-live", input: {} });
    if (!queued.ok) throw new Error("expected a run");
    const { log, lines } = recorder();
    const seen: string[] = [];

    const result = await executePublishRun({
      db,
      runId: queued.runId,
      log,
      work: async ({ run, step }) => {
        seen.push(run.status);
        await step("build-output", async () => {
          const during = await latestPublishRun(db, siteId);
          seen.push(`${during?.status}:${during?.step}`);
        });
        await step("sync-live", async () => undefined);
        return { status: "succeeded" };
      }
    });

    expect(result?.status).toBe("succeeded");
    expect(seen).toEqual(["running", "running:build-output"]);
    const run = await latestPublishRun(db, siteId);
    expect(run?.status).toBe("succeeded");
    expect(run?.step).toBeNull();
    expect((run?.timings as Array<{ step: string }>).map((item) => item.step)).toEqual([
      "build-output",
      "sync-live"
    ]);
    expect(await siteStatus(db, siteId)).toBe("live");
    const steps = lines.filter((line) => line.message === "publish step");
    expect(steps.map((line) => line.fields.step)).toEqual(["build-output", "sync-live"]);
    for (const line of steps) {
      expect(line.fields).toMatchObject({
        siteId,
        runId: queued.runId,
        kind: "go-live",
        outcome: "ok"
      });
      expect(typeof line.fields.durationMs).toBe("number");
    }
    expect(lines.at(-1)).toMatchObject({
      message: "publish finished",
      fields: { siteId, status: "succeeded" }
    });
  });

  it("fails the run with the thrown message, keeps the phase, and sends a first publish back to its draft", async () => {
    const { db, siteId } = await database("preview");
    const queued = await enqueuePublish({ db, siteId, kind: "go-live", input: {} });
    if (!queued.ok) throw new Error("expected a run");
    const { log, lines } = recorder();
    const cause = new Error("KVS is unreachable");

    const result = await executePublishRun({
      db,
      runId: queued.runId,
      log,
      work: async ({ step }) => {
        await step("sync-live", async () => undefined);
        await step("host-map", async () => {
          throw new PublishFailure("The address could not be updated.", { cause });
        });
        return { status: "succeeded" };
      }
    });

    expect(result?.status).toBe("failed");
    expect(result?.error).toBeInstanceOf(PublishFailure);
    const run = await latestPublishRun(db, siteId);
    expect(run).toMatchObject({
      status: "failed",
      error: "The address could not be updated.",
      step: "host-map"
    });
    expect(await siteStatus(db, siteId)).toBe("preview");
    const failedStep = lines.find((line) => line.fields.outcome === "failed");
    expect(failedStep).toMatchObject({ level: "warn", fields: { step: "host-map", siteId } });
  });

  it("leaves a first publish live when a phase after the switch fails", async () => {
    const { db, siteId } = await database("preview");
    const queued = await enqueuePublish({ db, siteId, kind: "go-live", input: {} });
    if (!queued.ok) throw new Error("expected a run");

    const result = await executePublishRun({
      db,
      runId: queued.runId,
      log: recorder().log,
      work: async ({ step }) => {
        await step("switch", () => switchLive(db, siteId));
        await step("host-map", async () => {
          throw new PublishFailure("The address could not be updated.");
        });
        return { status: "succeeded" };
      }
    });

    expect(result?.status).toBe("failed");
    expect(await latestPublishRun(db, siteId)).toMatchObject({
      status: "failed",
      step: "host-map"
    });
    expect(await siteStatus(db, siteId)).toBe("live");
  });

  it("keeps an unexpected error's text out of the run and says where it stopped", async () => {
    const { db, siteId } = await database("live");
    const queued = await enqueuePublish({ db, siteId, kind: "draft", input: {} });
    if (!queued.ok) throw new Error("expected a run");

    await executePublishRun({
      db,
      runId: queued.runId,
      log: recorder().log,
      describeFailure: (step) => `stopped at ${step}`,
      work: async ({ step }) => {
        await step("sync-live", async () => {
          throw new Error("AccessDenied: arn:aws:s3:::secret-bucket");
        });
        return { status: "succeeded" };
      }
    });

    const run = await latestPublishRun(db, siteId);
    expect(run?.error).toBe("stopped at sync-live");
    expect(run?.error).not.toContain("secret-bucket");
    expect(await siteStatus(db, siteId)).toBe("live");
  });

  it("ends as blocked when the checks refuse the publish", async () => {
    const { db, siteId } = await database("preview");
    const queued = await enqueuePublish({ db, siteId, kind: "go-live", input: {} });
    if (!queued.ok) throw new Error("expected a run");

    const result = await executePublishRun({
      db,
      runId: queued.runId,
      log: recorder().log,
      work: async () => ({ status: "blocked", error: "Checks stopped it." })
    });

    expect(result).toMatchObject({ status: "blocked" });
    expect(result?.error).toBeUndefined();
    expect(await latestPublishRun(db, siteId)).toMatchObject({
      status: "blocked",
      error: "Checks stopped it."
    });
    expect(await siteStatus(db, siteId)).toBe("preview");
  });

  it("beats while it works, so a long phase is not mistaken for a dead one", async () => {
    const { db, siteId } = await database("live");
    const queued = await enqueuePublish({ db, siteId, kind: "draft", input: {} });
    if (!queued.ok) throw new Error("expected a run");
    const before = (await latestPublishRun(db, siteId))?.updatedAt.getTime() ?? 0;
    let during = 0;

    const result = await executePublishRun({
      db,
      runId: queued.runId,
      log: recorder().log,
      heartbeatMs: 10,
      work: async () => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        during = (await latestPublishRun(db, siteId))?.updatedAt.getTime() ?? 0;
        return { status: "succeeded" };
      }
    });

    expect(result?.status).toBe("succeeded");
    expect(during).toBeGreaterThan(before);
  });

  it("stops before the next phase once its run was failed as stale", async () => {
    const { db, siteId } = await database("live");
    const queued = await enqueuePublish({ db, siteId, kind: "draft", input: {} });
    if (!queued.ok) throw new Error("expected a run");
    const { log, lines } = recorder();
    const after = vi.fn(async () => undefined);

    const result = await executePublishRun({
      db,
      runId: queued.runId,
      log,
      work: async ({ step }) => {
        await step("build-output", async () => {
          await failStalePublishRuns(db, siteId, Date.now() + PUBLISH_STALE_MS + 1000);
        });
        await step("switch", after);
        return { status: "succeeded" };
      }
    });

    expect(after).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "failed" });
    expect(result?.error).toBeUndefined();
    expect(await latestPublishRun(db, siteId)).toMatchObject({
      status: "failed",
      error: PUBLISH_INTERRUPTED
    });
    expect(lines.some((line) => line.message.startsWith("publish stopped"))).toBe(true);
  });

  it("does not touch the run that replaced it", async () => {
    const { db, siteId } = await database("live");
    const queued = await enqueuePublish({ db, siteId, kind: "draft", input: {} });
    if (!queued.ok) throw new Error("expected a run");
    let replacement = "";

    await executePublishRun({
      db,
      runId: queued.runId,
      log: recorder().log,
      work: async ({ step }) => {
        await step("build-output", async () => {
          await failStalePublishRuns(db, siteId, Date.now() + PUBLISH_STALE_MS + 1000);
          const next = await enqueuePublish({ db, siteId, kind: "draft", input: {} });
          if (!next.ok) throw new Error("expected a run");
          replacement = next.runId;
        });
        await step("switch", async () => undefined);
        return { status: "succeeded" };
      }
    });

    const rows = await db.select().from(publishRun).where(eq(publishRun.id, replacement));
    expect(rows[0]).toMatchObject({ status: "queued", error: null });
  });

  it("keeps working when the check that it is still running cannot be read", async () => {
    const { db, siteId } = await database("live");
    const queued = await enqueuePublish({ db, siteId, kind: "draft", input: {} });
    if (!queued.ok) throw new Error("expected a run");
    const { log, lines } = recorder();
    let reads = 0;
    const flaky = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "select") {
          reads += 1;
          // The first read loads the run. The ones after it are the still-running checks.
          if (reads > 1) {
            return () => {
              throw new Error("connection lost");
            };
          }
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    }) as Database;

    const result = await executePublishRun({
      db: flaky,
      runId: queued.runId,
      log,
      work: async ({ step }) => {
        await step("switch", async () => undefined);
        return { status: "succeeded" };
      }
    });

    expect(result?.status).toBe("succeeded");
    expect(lines.some((line) => line.message.includes("still running"))).toBe(true);
  });

  it("does not start a run another process already took", async () => {
    const { db, siteId } = await database("live");
    const queued = await enqueuePublish({ db, siteId, kind: "draft", input: {} });
    if (!queued.ok) throw new Error("expected a run");
    const work = vi.fn(async () => ({ status: "succeeded" as const }));

    await executePublishRun({ db, runId: queued.runId, log: recorder().log, work });
    const again = await executePublishRun({ db, runId: queued.runId, log: recorder().log, work });

    expect(again).toBeUndefined();
    expect(work).toHaveBeenCalledTimes(1);
  });
});

describe("timing the phases", () => {
  it("takes a nested phase out of the one around it", async () => {
    let clock = 0;
    const { log, lines } = recorder();
    const step = createStepRunner({
      context: { siteId: "site-1" },
      log,
      now: () => clock
    });

    await step("sync-live", async () => {
      clock += 300;
      await step("invalidate-cdn", async () => {
        clock += 500;
      });
      clock += 200;
    });

    const byStep = Object.fromEntries(
      lines.map((line) => [line.fields.step as string, line.fields.durationMs])
    );
    expect(byStep).toEqual({ "invalidate-cdn": 500, "sync-live": 500 });
  });

  it("logs a failed phase with its error and rethrows", async () => {
    const { log, lines } = recorder();
    const step = createStepRunner({ context: { siteId: "site-1" }, log });
    const error = new Error("nope");

    await expect(
      step("review", async () => {
        throw error;
      })
    ).rejects.toBe(error);

    expect(lines[0]).toMatchObject({
      level: "warn",
      fields: { siteId: "site-1", step: "review", outcome: "failed", err: error }
    });
  });

  it("does not let a failed progress write break the publish", async () => {
    const { log, lines } = recorder();
    const step = createStepRunner({
      context: { siteId: "site-1" },
      log,
      onStart: async () => {
        throw new Error("database is down");
      },
      onFinish: async () => {
        throw new Error("database is down");
      }
    });

    await expect(step("review", async () => "done")).resolves.toBe("done");
    expect(lines.filter((line) => line.level === "warn")).toHaveLength(2);
  });
});
