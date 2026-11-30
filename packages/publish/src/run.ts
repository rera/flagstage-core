import { randomUUID } from "node:crypto";

import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";

import type { Database } from "@flagstage/db";
import { publishRun, site } from "@flagstage/db";

/**
 * What a publish run does. `go-live` is the first publish of an imported site.
 * `draft` publishes the site's draft, `change` publishes an approved chat
 * change, and `restore` points the live site at an older version.
 */
export const PUBLISH_KINDS = ["go-live", "draft", "change", "restore"] as const;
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
  restore: ["switch", "sync-live", "invalidate-cdn", "host-map"]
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
  { ok: true; runId: string; coalesced: boolean } | { ok: false; reason: "missing" | "busy" };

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
 * Fail the site's queued or running publishes that stopped beating. The web
 * process that ran one restarted or died, so the run will not finish on its own.
 * A site that was waiting on the first publish goes back to its draft, or is
 * live when the run died after the switch. Returns how many runs it failed.
 */
export async function failStalePublishRuns(
  db: Database,
  siteId: string,
  now = Date.now()
): Promise<number> {
  const failed = await db
    .update(publishRun)
    .set({ status: "failed", error: PUBLISH_INTERRUPTED, finishedAt: new Date(now) })
    .where(
      and(
        eq(publishRun.siteId, siteId),
        inArray(publishRun.status, ["queued", "running"]),
        lt(publishRun.updatedAt, new Date(now - PUBLISH_STALE_MS))
      )
    )
    .returning({ id: publishRun.id });
  if (failed.length > 0) {
    await db
      .update(site)
      .set({ status: unfinishedFirstPublishStatus })
      .where(and(eq(site.id, siteId), eq(site.status, "publishing")));
  }
  return failed.length;
}

/**
 * Record that a site should be published. Nothing is published here, so the
 * request that calls it can return at once.
 *
 * The site row is locked while the runs are read and the new one is written,
 * and the table allows one queued or running run per site. A second click for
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
    const rows = await tx
      .select()
      .from(site)
      .where(eq(site.id, input.siteId))
      .for("update")
      .limit(1);
    const found = rows[0];
    if (!found) return { ok: false as const, reason: "missing" as const };
    await failStalePublishRuns(tx as unknown as Database, input.siteId, now);
    const active = await tx
      .select()
      .from(publishRun)
      .where(
        and(eq(publishRun.siteId, input.siteId), inArray(publishRun.status, ["queued", "running"]))
      )
      .limit(1);
    if (active[0]) {
      if (active[0].kind === input.kind && sameInput(active[0].input, payload)) {
        return { ok: true as const, runId: active[0].id, coalesced: true };
      }
      return { ok: false as const, reason: "busy" as const };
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
      // Read the status in the update: reaping a stale run above may have just changed it.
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
  outcome: PublishOutcome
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
    .where(and(eq(publishRun.id, runId), inArray(publishRun.status, ["queued", "running"])))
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
 * and the run says only which phase stopped.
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
