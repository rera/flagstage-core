import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";

import type { Database } from "@flagstage/db";
import { importRun, site } from "@flagstage/db";

/** What the task platform says about one import task. */
export type ImportTaskState =
  { state: "running" } | { state: "stopped"; reason: string } | { state: "missing" };

/** Looks up the import task behind a run. The web process backs it with ECS `DescribeTasks`. */
export type ImportTaskLookup = (taskArn: string) => Promise<ImportTaskState>;

/**
 * A new task can be missing from the platform's view for a moment, so a run
 * younger than this is left alone.
 */
export const DEAD_RUN_GRACE_MS = 60_000;

function deadRunMessage(state: ImportTaskState): string | undefined {
  if (state.state === "stopped") {
    return `The import task stopped before the import finished: ${state.reason}`;
  }
  if (state.state === "missing") {
    return "The import task is no longer running, and the platform has no record of why it stopped.";
  }
  return undefined;
}

/**
 * Fail the import runs of one site whose task has stopped. A run that is
 * queued or running with a recorded task, but whose task is stopped or gone,
 * will never finish on its own, so it is marked failed with the stop reason
 * and the site leaves "importing". A lookup that errors leaves the run as it
 * is, to be checked again on the next view. Returns how many runs it failed.
 */
export async function failDeadImportRuns(input: {
  db: Database;
  siteId: string;
  lookup: ImportTaskLookup;
  now?: number;
}): Promise<number> {
  const now = input.now ?? Date.now();
  const runs = await input.db
    .select({
      id: importRun.id,
      taskArn: importRun.taskArn,
      createdAt: importRun.createdAt
    })
    .from(importRun)
    .where(
      and(
        eq(importRun.siteId, input.siteId),
        inArray(importRun.status, ["queued", "running"]),
        isNotNull(importRun.taskArn)
      )
    );
  let failed = 0;
  for (const run of runs) {
    if (!run.taskArn || now - run.createdAt.getTime() < DEAD_RUN_GRACE_MS) continue;
    const message = await input.lookup(run.taskArn).then(deadRunMessage, () => undefined);
    if (!message) continue;
    // The status check keeps a run that finished since the read from being overwritten.
    const updated = await input.db
      .update(importRun)
      .set({ status: "failed", error: message, updatedAt: new Date(now) })
      .where(and(eq(importRun.id, run.id), inArray(importRun.status, ["queued", "running"])))
      .returning({ id: importRun.id });
    if (updated.length === 0) continue;
    failed += 1;
    await input.db
      .update(site)
      .set({ status: "failed" })
      .where(and(eq(site.id, input.siteId), eq(site.status, "importing")));
    await input.db
      .execute(sql`select pg_notify('flagstage_chat', ${input.siteId})`)
      .catch(() => undefined);
  }
  return failed;
}
