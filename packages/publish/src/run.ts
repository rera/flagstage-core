import { randomUUID } from "node:crypto";

import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "@flagstage/db";
import { publishRun, site } from "@flagstage/db";

/**
 * What a publish run does. `go-live` is the first publish of an imported site.
 * `draft` publishes the site's draft, `change` publishes an approved chat
 * change, and `restore` points the live site at an older version. `host-map`
 * writes the live site's address at the edge again and does nothing else.
 */
export const PUBLISH_KINDS = ["go-live", "draft", "change", "restore", "host-map"] as const;
export type PublishKind = (typeof PUBLISH_KINDS)[number];

/** The phases of a publish, in the order each kind runs them. A kind skips the ones it does not need. */
export const PUBLISH_PLAN: Record<PublishKind, readonly PublishStepName[]> = {
  "go-live": [
    "edge-redirects",
    "build-output",
    "review",
    "edge-rules",
    "switch",
    "sync-live",
    "invalidate-cdn",
    "host-map"
  ],
  draft: [
    "build-output",
    "review",
    "edge-rules",
    "edge-redirects",
    "switch",
    "sync-live",
    "invalidate-cdn",
    "host-map"
  ],
  change: [
    "edge-redirects",
    "rebuild",
    "build-output",
    "review",
    "edge-rules",
    "switch",
    "sync-live",
    "invalidate-cdn",
    "host-map"
  ],
  restore: ["switch", "sync-live", "invalidate-cdn", "host-map"],
  "host-map": ["host-map"]
};

export type PublishStepName =
  | "edge-redirects"
  | "rebuild"
  | "build-output"
  | "review"
  | "edge-rules"
  | "switch"
  | "sync-live"
  | "invalidate-cdn"
  | "host-map";

export type PublishRunStatus = "queued" | "running" | "succeeded" | "failed" | "blocked";

/** What a kind needs to know beyond the site. */
export type PublishInput = { snapshotId?: string; changeRequestId?: string };

export type StepTiming = { step: string; ms: number };

export type PublishRunRow = typeof publishRun.$inferSelect;

/** A run whose heartbeat is older than this belongs to a process that is gone. */
export const PUBLISH_STALE_MS = 2 * 60_000;
export const PUBLISH_HEARTBEAT_MS = 15_000;

/**
 * Thrown between phases when the run was ended from outside, because its
 * heartbeat went stale and the run was failed. The work stops at the next phase
 * so it cannot overlap the run that replaces it.
 */
export class PublishAborted extends Error {
  constructor() {
    super("The publish run was ended before it finished.");
    this.name = "PublishAborted";
  }
}

export const PUBLISH_INTERRUPTED =
  "The publish was interrupted before it finished. Nothing is lost, so you can try again.";

/** A failure whose message is fit to show to the person who asked for the publish. */
export class PublishFailure extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PublishFailure";
  }
}

export type PublishLog = {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
};

/** Runs one phase of a publish. Phases are timed, logged, and recorded on the run. */
export type StepRunner = <T>(step: PublishStepName, work: () => Promise<T>) => Promise<T>;

/** For callers that publish without a run, such as tests and the scheduled publish. */
export const untimedSteps: StepRunner = (_step, work) => work();

/**
 * Times each phase and writes one structured line for it: the phase, how long
 * it took, and the site. A phase that runs inside another, such as the CDN
 * invalidation inside the live sync, is timed on its own and taken out of the
 * outer phase's duration, so the durations add up to the publish.
 */
export function createStepRunner(input: {
  context: Record<string, unknown>;
  log: PublishLog;
  /** Runs before each phase starts. A throw stops the publish without running the phase. */
  guard?: (step: PublishStepName) => Promise<void>;
  onStart?: (step: PublishStepName) => Promise<void>;
  onFinish?: (step: PublishStepName, ms: number) => Promise<void>;
  now?: () => number;
}): StepRunner {
  const now = input.now ?? Date.now;
  const open: Array<{ nestedMs: number }> = [];
  const safely = async (what: string, work: (() => Promise<void>) | undefined) => {
    try {
      await work?.();
    } catch (error) {
      input.log.warn({ ...input.context, err: error }, `could not record the publish ${what}`);
    }
  };
  return async <T>(step: PublishStepName, work: () => Promise<T>): Promise<T> => {
    await input.guard?.(step);
    const frame = { nestedMs: 0 };
    open.push(frame);
    const started = now();
    await safely("step", input.onStart && (() => input.onStart!(step)));
    let outcome: "ok" | "failed" = "ok";
    let failure: unknown;
    try {
      return await work();
    } catch (error) {
      outcome = "failed";
      failure = error;
      throw error;
    } finally {
      const total = now() - started;
      open.pop();
      const parent = open.at(-1);
      if (parent) parent.nestedMs += total;
      const durationMs = Math.max(0, total - frame.nestedMs);
      const line = { ...input.context, step, durationMs, outcome };
      if (outcome === "ok") input.log.info(line, "publish step");
      else input.log.warn({ ...line, err: failure }, "publish step");
      await safely("timing", input.onFinish && (() => input.onFinish!(step, durationMs)));
    }
  };
}

export type EnqueueOutcome =
  | { ok: true; runId: string; coalesced: boolean }
  | { ok: false; reason: "missing" | "busy" | "live" };

function sameInput(left: unknown, right: PublishInput): boolean {
  const read = (value: unknown) => {
    const record = (value ?? {}) as PublishInput;
    return `${record.snapshotId ?? ""}\0${record.changeRequestId ?? ""}`;
  };
  return read(left) === read(right);
}

/**
 * The status of a site whose first publish ended without succeeding. Once the
 * switch moved the live pointer the site serves that version, so it is live
 * even though a later phase failed. Before the switch it is still a draft.
 */
const unfinishedFirstPublishStatus = sql<string>`case when ${site.currentSnapshotId} is null then 'preview' else 'live' end`;

/**
 * Fail the queued or running publishes that stopped beating, for one site or,
 * with no site, for every site. The web process that ran one restarted or died,
 * so the run will not finish on its own. A site that was waiting on the first
 * publish goes back to its draft, or is live when the run died after the
 * switch. The runs and the site change in one statement, so a reader that sees
 * a run failed never sees its site still publishing, however many requests
 * reap at once. Returns how many runs this call failed.
 */
export async function failStalePublishRuns(
  db: Database,
  siteId?: string,
  now = Date.now()
): Promise<number> {
  // Pulling the worker image can take longer than a running job's heartbeat timeout.
  const queueTimeout =
    process.env.PUBLISH_FUNCTION_NAME || process.env.MAINTENANCE_TASK
      ? 10 * 60_000
      : PUBLISH_STALE_MS;
  const result = await db.execute<{ failed: number }>(sql`
    with failed as (
      update publish_run
      set status = 'failed', error = ${PUBLISH_INTERRUPTED}, finished_at = ${new Date(now).toISOString()}
      where ((status = 'queued' and updated_at < ${new Date(now - queueTimeout).toISOString()})
          or (status = 'running' and updated_at < ${new Date(now - PUBLISH_STALE_MS).toISOString()}))
        and (${siteId ?? null}::text is null or site_id = ${siteId ?? null})
      returning site_id
    ), settled as (
      update site
      set status = case when current_snapshot_id is null then 'preview' else 'live' end
      where status = 'publishing' and id in (select site_id from failed)
    )
    select count(*)::int as failed from failed
  `);
  return Number(result.rows[0]?.failed ?? 0);
}

/** The site's queued or running publish. Nothing is reaped, so it takes no run locks. */
export async function readActivePublishRun(
  db: Database,
  siteId: string
): Promise<PublishRunRow | undefined> {
  const active = await db
    .select()
    .from(publishRun)
    .where(and(eq(publishRun.siteId, siteId), inArray(publishRun.status, ["queued", "running"])))
    .limit(1);
  return active[0];
}

/** The site's queued or running publish, after failing the ones whose process is gone. */
export async function activePublishRun(
  db: Database,
  siteId: string,
  now = Date.now()
): Promise<PublishRunRow | undefined> {
  await failStalePublishRuns(db, siteId, now);
  return readActivePublishRun(db, siteId);
}

/**
 * A go-live from a page that was opened before the site went live. It would
 * publish the import snapshot over whatever the site has published since. Going
 * live again with the version that is already live is allowed: it is how a
 * first publish that failed after the switch is retried.
 */
export function isStaleGoLive(
  currentSnapshotId: string | null | undefined,
  snapshotId: string | undefined
): boolean {
  return Boolean(currentSnapshotId) && currentSnapshotId !== snapshotId;
}

/**
 * Record that a site should be published. Nothing is published here, so the
 * request that calls it can return at once.
 *
 * Dead runs are failed first, then the site row is locked while the runs are
 * read and the new one is written, and the table allows one queued or running run per site. A second click for
 * the same publish gets the run that is already going (`coalesced`). A
 * different publish while one is going is refused as `busy`. A first publish
 * puts the site in `publishing` until the run ends.
 */
export async function enqueuePublish(input: {
  db: Database;
  siteId: string;
  kind: PublishKind;
  input?: PublishInput;
  actorUserId?: string | null;
  now?: number;
}): Promise<EnqueueOutcome> {
  const now = input.now ?? Date.now();
  const payload = input.input ?? {};
  return input.db.transaction(async (tx) => {
    // Reaping locks the run rows and then the site row, so this transaction takes its locks in
    // that order too. Locking the site first would deadlock with a reap in another request.
    await failStalePublishRuns(tx as unknown as Database, input.siteId, now);
    const rows = await tx
      .select()
      .from(site)
      .where(eq(site.id, input.siteId))
      .for("update")
      .limit(1);
    const found = rows[0];
    if (!found) return { ok: false as const, reason: "missing" as const };
    const active = await readActivePublishRun(tx as unknown as Database, input.siteId);
    if (active) {
      if (active.kind === input.kind && sameInput(active.input, payload)) {
        return { ok: true as const, runId: active.id, coalesced: true };
      }
      return { ok: false as const, reason: "busy" as const };
    }
    if (input.kind === "go-live" && isStaleGoLive(found.currentSnapshotId, payload.snapshotId)) {
      return { ok: false as const, reason: "live" as const };
    }
    const runId = randomUUID();
    await tx.insert(publishRun).values({
      id: runId,
      siteId: input.siteId,
      kind: input.kind,
      status: "queued",
      input: payload,
      actorUserId: input.actorUserId ?? null,
      createdAt: new Date(now),
      updatedAt: new Date(now)
    });
    if (input.kind === "go-live") {
      await tx
        .update(site)
        .set({ status: "publishing" })
        .where(and(eq(site.id, input.siteId), eq(site.status, "preview")));
    }
    return { ok: true as const, runId, coalesced: false };
  });
}

/** Move a queued run to running. False when another process already took it, or it was failed. */
export async function beginPublishRun(db: Database, runId: string): Promise<boolean> {
  const now = new Date();
  const started = await db
    .update(publishRun)
    .set({ status: "running", startedAt: now, updatedAt: now })
    .where(and(eq(publishRun.id, runId), eq(publishRun.status, "queued")))
    .returning({ id: publishRun.id });
  return started.length > 0;
}

/** False once the run was ended from outside, such as failed as stale. */
export async function isPublishRunRunning(db: Database, runId: string): Promise<boolean> {
  const rows = await db
    .select({ status: publishRun.status })
    .from(publishRun)
    .where(eq(publishRun.id, runId))
    .limit(1);
  return rows[0]?.status === "running";
}

export async function heartbeatPublishRun(db: Database, runId: string): Promise<void> {
  await db
    .update(publishRun)
    .set({ updatedAt: new Date() })
    .where(and(eq(publishRun.id, runId), eq(publishRun.status, "running")));
}

export async function setPublishStep(
  db: Database,
  runId: string,
  step: PublishStepName
): Promise<void> {
  await db
    .update(publishRun)
    .set({ step, updatedAt: new Date() })
    .where(and(eq(publishRun.id, runId), eq(publishRun.status, "running")));
}

export async function addPublishTiming(
  db: Database,
  runId: string,
  step: PublishStepName,
  ms: number
): Promise<void> {
  const entry = JSON.stringify([{ step, ms } satisfies StepTiming]);
  await db
    .update(publishRun)
    .set({ timings: sql`${publishRun.timings} || ${entry}::jsonb`, updatedAt: new Date() })
    .where(and(eq(publishRun.id, runId), eq(publishRun.status, "running")));
}

export type PublishOutcome =
  { status: "succeeded" } | { status: "blocked" | "failed"; error: string };

/**
 * End a run. A site that was waiting on its first publish goes live, or back to
 * its draft when the run stopped before the switch.
 */
export async function finishPublishRun(
  db: Database,
  runId: string,
  outcome: PublishOutcome,
  expectedStatus?: "queued" | "running"
): Promise<PublishRunRow | undefined> {
  const now = new Date();
  const ended = await db
    .update(publishRun)
    .set({
      status: outcome.status,
      error: outcome.status === "succeeded" ? null : outcome.error,
      // A failed run keeps the phase it stopped in, so the page can say where.
      ...(outcome.status === "succeeded" ? { step: null } : {}),
      finishedAt: now,
      updatedAt: now
    })
    .where(
      and(
        eq(publishRun.id, runId),
        expectedStatus
          ? eq(publishRun.status, expectedStatus)
          : inArray(publishRun.status, ["queued", "running"])
      )
    )
    .returning();
  const run = ended[0];
  if (!run) return undefined;
  await db
    .update(site)
    .set({ status: outcome.status === "succeeded" ? "live" : unfinishedFirstPublishStatus })
    .where(and(eq(site.id, run.siteId), eq(site.status, "publishing")));
  return run;
}

export async function latestPublishRun(
  db: Database,
  siteId: string
): Promise<PublishRunRow | undefined> {
  const rows = await db
    .select()
    .from(publishRun)
    .where(eq(publishRun.siteId, siteId))
    .orderBy(desc(publishRun.createdAt))
    .limit(1);
  return rows[0];
}

/**
 * What Retry should run for a failed run. A run that stopped at the host
 * mapping already switched the site and copied its files, so running the whole
 * publish again would redo work that cannot be redone, such as publishing a
 * draft that is no longer the draft. Only the host mapping runs again.
 */
export function retryOf(
  run: Pick<PublishRunRow, "kind" | "status" | "step" | "input"> | undefined
): { kind: PublishKind; input: PublishInput } | undefined {
  if (!run || run.status !== "failed") return undefined;
  if (!(PUBLISH_KINDS as readonly string[]).includes(run.kind)) return undefined;
  if (run.step === "host-map") return { kind: "host-map", input: {} };
  return { kind: run.kind as PublishKind, input: (run.input ?? {}) as PublishInput };
}

/**
 * The status to show for a site, given its latest publish run. A site that
 * says `publishing` while no run is active is one whose dead run was failed by
 * another request after this one read the site. That request fixed the row, so
 * the page shows what the row now holds.
 */
export function displayedSiteStatus(
  found: Pick<typeof site.$inferSelect, "status" | "currentSnapshotId">,
  latest: Pick<PublishRunRow, "status"> | undefined
): string {
  if (found.status !== "publishing" || isActivePublish(latest)) return found.status;
  return found.currentSnapshotId ? "live" : "preview";
}

export function isActivePublish(run: Pick<PublishRunRow, "status"> | undefined): boolean {
  return run?.status === "queued" || run?.status === "running";
}

export type PublishExecution = {
  run: PublishRunRow;
  status: PublishRunRow["status"];
  /** The error that ended the run, for the failure metric. Unset on success and on a block. */
  error?: unknown;
};

/**
 * Run one queued publish to the end. Starts the run, keeps its heartbeat while
 * `work` runs, records every phase through the step runner, and ends the run
 * with what `work` returned. Anything `work` throws fails the run. A
 * `PublishFailure` carries its own message. Any other error is logged in full
 * and the run says only which phase stopped. A run that was failed as stale
 * while this process kept working stops before its next phase, and its row is
 * left as the reaper wrote it.
 */
export async function executePublishRun(input: {
  db: Database;
  runId: string;
  log: PublishLog;
  work: (context: { run: PublishRunRow; step: StepRunner }) => Promise<PublishOutcome>;
  describeFailure?: (step: string | null) => string;
  heartbeatMs?: number;
}): Promise<PublishExecution | undefined> {
  const { db, runId, log } = input;
  if (!(await beginPublishRun(db, runId))) return undefined;
  const rows = await db.select().from(publishRun).where(eq(publishRun.id, runId)).limit(1);
  const run = rows[0];
  if (!run) return undefined;
  const context = { siteId: run.siteId, runId, kind: run.kind };
  const started = Date.now();
  let current: string | null = null;
  const step = createStepRunner({
    context,
    log,
    guard: async () => {
      const running = await isPublishRunRunning(db, runId).catch((error: unknown) => {
        log.warn({ ...context, err: error }, "could not check that the publish is still running");
        return true;
      });
      if (!running) throw new PublishAborted();
    },
    onStart: async (name) => {
      current = name;
      await setPublishStep(db, runId, name);
    },
    onFinish: (name, ms) => addPublishTiming(db, runId, name, ms)
  });
  const beat = setInterval(() => {
    heartbeatPublishRun(db, runId).catch((error: unknown) =>
      log.warn({ ...context, err: error }, "could not record the publish heartbeat")
    );
  }, input.heartbeatMs ?? PUBLISH_HEARTBEAT_MS);
  beat.unref();
  let outcome: PublishOutcome;
  let failure: unknown;
  try {
    outcome = await input.work({ run, step });
  } catch (error) {
    if (error instanceof PublishAborted) {
      clearInterval(beat);
      log.warn(
        { ...context, durationMs: Date.now() - started },
        "publish stopped: its run was ended while it was working"
      );
      return { run, status: "failed" };
    }
    failure = error;
    outcome = {
      status: "failed",
      error:
        error instanceof PublishFailure
          ? error.message
          : (input.describeFailure?.(current) ??
            "The publish did not finish. Try again. If it keeps failing, ask an administrator to check the server log.")
    };
  } finally {
    clearInterval(beat);
  }
  const ended = await finishPublishRun(db, runId, outcome);
  log.info(
    {
      ...context,
      status: outcome.status,
      durationMs: Date.now() - started,
      steps: ended?.timings ?? []
    },
    "publish finished"
  );
  return { run, status: outcome.status, error: failure };
}
