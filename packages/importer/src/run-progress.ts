import { and, eq, sql } from "drizzle-orm";

import type { Database } from "@flagstage/db";
import { importRun } from "@flagstage/db";

import type { ImportProgress } from "./interface";

/**
 * The most often a running import writes to its row: progress when it changed,
 * and otherwise a heartbeat. Pages and assets finish many times a second, and
 * the progress view reads the row every couple of seconds, so a write per file
 * only costs the database.
 */
export const RUN_PROGRESS_INTERVAL_MS = 3_000;

/**
 * An import that runs inside the web or CLI process, with no task to ask the
 * platform about, whose row has not been written for this long belongs to a
 * process that is gone.
 */
export const RUN_STALE_MS = 5 * 60_000;

/** The run was replaced, failed, or deleted while this process was still working on it. */
export class RunSupersededError extends Error {
  constructor() {
    super("This import was replaced by another run.");
    this.name = "RunSupersededError";
  }
}

export type RunProgress = {
  /** Records progress. A change of stage is written at once, anything else on the next beat. */
  report(progress: ImportProgress): Promise<void>;
  /** Writes what is waiting, and a heartbeat, now. */
  flush(): Promise<void>;
  /** Like `flush`, and throws {@link RunSupersededError} when the run is no longer running. */
  confirm(): Promise<void>;
  /** Stops the beat and waits for a write in flight. Writes nothing more. */
  stop(): Promise<void>;
};

/**
 * Keeps one running import's row current. Every write is conditional on the
 * run still being `running`, so it also tells the process that a retry or a
 * delete has taken the run away. `stats` is merged rather than replaced, and
 * `skipped`, which only grows and can be long, is sent only when its length
 * changed.
 */
export function trackRunProgress(input: {
  db: Database;
  importRunId: string;
  siteId: string;
  intervalMs?: number;
  warn?: (error: unknown) => void;
}): RunProgress {
  const { db, importRunId, siteId } = input;
  let latest: ImportProgress | undefined;
  let dirty = false;
  let superseded = false;
  let skippedWritten = 0;
  let writing: Promise<void> = Promise.resolve();

  const write = async () => {
    if (superseded) return;
    const progress = dirty ? latest : undefined;
    dirty = false;
    const skippedSent = progress?.skipped.length ?? skippedWritten;
    const patch = progress && {
      ...(progress.stage ? { stage: progress.stage } : {}),
      pagesFound: progress.pagesFound,
      pagesDone: progress.pagesDone,
      ...(progress.pagesProcessed === undefined ? {} : { pagesProcessed: progress.pagesProcessed }),
      ...(progress.skipped.length === skippedWritten ? {} : { skipped: progress.skipped })
    };
    try {
      const rows = await db
        .update(importRun)
        .set({
          ...(patch ? { stats: sql`${importRun.stats} || ${JSON.stringify(patch)}::jsonb` } : {}),
          updatedAt: new Date()
        })
        .where(and(eq(importRun.id, importRunId), eq(importRun.status, "running")))
        .returning({ id: importRun.id });
      if (rows.length === 0) {
        superseded = true;
        clearInterval(beat);
        return;
      }
      if (progress) {
        skippedWritten = skippedSent;
        await db.execute(sql`select pg_notify('flagstage_chat', ${siteId})`).catch(() => undefined);
      }
    } catch (error) {
      if (progress) dirty = true;
      input.warn?.(error);
    }
  };

  const flush = () => (writing = writing.then(write));
  const beat = setInterval(() => void flush(), input.intervalMs ?? RUN_PROGRESS_INTERVAL_MS);
  beat.unref();

  return {
    async report(progress) {
      if (superseded) throw new RunSupersededError();
      const changedStage = !latest || progress.stage !== latest.stage;
      latest = progress;
      dirty = true;
      if (changedStage) await flush();
      if (superseded) throw new RunSupersededError();
    },
    flush,
    async confirm() {
      await flush();
      if (superseded) throw new RunSupersededError();
    },
    async stop() {
      clearInterval(beat);
      await writing;
    }
  };
}
