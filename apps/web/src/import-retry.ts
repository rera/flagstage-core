import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";

import { emitFailure, failureLogger } from "@flagstage/config";
import { importRun, site, type Database } from "@flagstage/db";
import { isSealed } from "@flagstage/importer";

type RunRow = typeof importRun.$inferSelect;

/**
 * A queued run with no recorded task is waiting for a start that never
 * landed once it has waited this long. A new task is recorded within seconds.
 */
export const QUEUED_STUCK_MS = 5 * 60_000;

export type RetryRefusal = "none" | "live" | "unavailable" | "credentials";

export type RetryAssessment =
  { ok: true; previous: RunRow; stuck: string[] } | { ok: false; reason: RetryRefusal };

function isStuck(run: RunRow, now: number): boolean {
  return run.status === "queued" && !run.taskArn && now - run.createdAt.getTime() > QUEUED_STUCK_MS;
}

/** A queued or running import that may still finish, so another one must not start. */
export function hasLiveRun(runs: RunRow[], now: number): boolean {
  return runs.some(
    (run) => (run.status === "queued" || run.status === "running") && !isStuck(run, now)
  );
}

function sealedSecretCount(options: unknown): number {
  if (!options || typeof options !== "object") return 0;
  const secrets = (options as { secrets?: unknown }).secrets;
  if (!secrets || typeof secrets !== "object") return 0;
  return Object.values(secrets).filter(isSealed).length;
}

/**
 * Whether a site's import can be started again. Call it after the dead-run
 * check, so a run whose task stopped already reads as failed.
 *
 * The importer removes a run's sealed secrets from its row once it opens them.
 * A source that needs secrets cannot be retried from such a row, and the
 * assessment says so rather than starting an import that fails.
 */
export function assessRetry(input: {
  sourceUrl: string | null;
  runs: RunRow[];
  now?: number;
}): RetryAssessment {
  const now = input.now ?? Date.now();
  const ordered = [...input.runs].sort(
    (left, right) =>
      left.createdAt.getTime() - right.createdAt.getTime() ||
      left.updatedAt.getTime() - right.updatedAt.getTime()
  );
  const latest = ordered.at(-1);
  if (!latest || !(input.sourceUrl || latest.sourceUrl)) return { ok: false, reason: "none" };
  if (hasLiveRun(ordered, now)) return { ok: false, reason: "live" };
  if (latest.status !== "failed" && !isStuck(latest, now))
    return { ok: false, reason: "unavailable" };
  const source = (latest.options as { source?: unknown } | null)?.source;
  if (source === "contentful" && sealedSecretCount(latest.options) === 0) {
    return { ok: false, reason: "credentials" };
  }
  return {
    ok: true,
    previous: latest,
    stuck: ordered.filter((run) => isStuck(run, now)).map((run) => run.id)
  };
}

export type ImportStart = (job: {
  siteId: string;
  runId: string;
  sourceUrl: string;
  source?: string;
}) => Promise<void>;

export type RetryOutcome =
  { ok: true; runId: string } | { ok: false; reason: RetryRefusal | "start" };

/**
 * Start the site's import again. The site row is locked while the runs are
 * read and the new one is written, so two clicks cannot start two imports. The
 * new run takes the previous run's options as stored, sealed secrets
 * included, and nothing here opens or logs them. The secrets move rather than
 * copy, so only the new run holds them until the importer scrubs it.
 */
export async function retryImport(input: {
  db: Database;
  siteId: string;
  start: ImportStart;
  now?: number;
}): Promise<RetryOutcome> {
  const { db, siteId } = input;
  const now = input.now ?? Date.now();
  const prepared = await db.transaction(async (tx) => {
    const rows = await tx.select().from(site).where(eq(site.id, siteId)).for("update").limit(1);
    const found = rows[0];
    if (!found) return { ok: false as const, reason: "none" as const };
    const runs = await tx.select().from(importRun).where(eq(importRun.siteId, siteId));
    const assessed = assessRetry({ sourceUrl: found.sourceUrl, runs, now });
    if (!assessed.ok) return assessed;
    if (assessed.stuck.length > 0) {
      await tx
        .update(importRun)
        .set({
          status: "failed",
          error: "The import never started. It was replaced by a retry.",
          updatedAt: new Date(now)
        })
        .where(inArray(importRun.id, assessed.stuck));
    }
    const runId = randomUUID();
    const sourceUrl = found.sourceUrl || assessed.previous.sourceUrl;
    const options = assessed.previous.options;
    await tx.insert(importRun).values({ id: runId, siteId, sourceUrl, status: "queued", options });
    await tx
      .update(importRun)
      .set({ options: sql`${importRun.options} - 'secrets'` })
      .where(inArray(importRun.id, [assessed.previous.id, ...assessed.stuck]));
    await tx.update(site).set({ status: "importing" }).where(eq(site.id, siteId));
    const source = (options as { source?: unknown } | null)?.source;
    return {
      ok: true as const,
      runId,
      sourceUrl,
      source: typeof source === "string" && source ? source : undefined
    };
  });
  if (!prepared.ok) return prepared;
  try {
    await input.start({
      siteId,
      runId: prepared.runId,
      sourceUrl: prepared.sourceUrl,
      source: prepared.source
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Import failed";
    await db
      .update(importRun)
      .set({ status: "failed", error: message, updatedAt: new Date() })
      .where(and(eq(importRun.id, prepared.runId), eq(importRun.status, "queued")));
    await db.update(site).set({ status: "failed" }).where(eq(site.id, siteId));
    emitFailure(
      failureLogger("web"),
      "import",
      { err: error, siteId, importRunId: prepared.runId },
      "import retry failed"
    );
    return { ok: false, reason: "start" };
  }
  return { ok: true, runId: prepared.runId };
}
