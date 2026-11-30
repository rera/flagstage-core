import type { DescribeTasksCommandOutput } from "@aws-sdk/client-ecs";

import { failureLogger } from "@flagstage/config";
import type { Database } from "@flagstage/db";
import { failDeadImportRuns, type ImportTaskState } from "@flagstage/importer";

/** The task the platform reports for `DescribeTasks`, as the importer's task state. */
export function importTaskState(response: DescribeTasksCommandOutput): ImportTaskState {
  const task = response.tasks?.[0];
  if (task) {
    if (task.lastStatus !== "STOPPED") return { state: "running" };
    const container = task.containers?.find((item) => item.name === "import");
    const parts = [
      task.stoppedReason ?? task.stopCode ?? "no reason given",
      container?.reason,
      container?.exitCode === undefined ? undefined : `exit code ${container.exitCode}`
    ].filter(Boolean);
    return { state: "stopped", reason: parts.join("; ") };
  }
  if ((response.failures ?? []).some((failure) => failure.reason === "MISSING")) {
    return { state: "missing" };
  }
  throw new Error(
    `DescribeTasks failed: ${(response.failures ?? []).map((failure) => failure.reason).join(", ")}`
  );
}

async function describeImportTask(taskArn: string): Promise<ImportTaskState> {
  const { ECSClient, DescribeTasksCommand } = await import("@aws-sdk/client-ecs");
  const response = await new ECSClient({}).send(
    new DescribeTasksCommand({ cluster: process.env.ECS_CLUSTER, tasks: [taskArn] })
  );
  return importTaskState(response);
}

/** Pages poll every couple of seconds. The platform is asked about a site once in this window. */
const CHECK_INTERVAL_MS = 30_000;
const checkedAt = new Map<string, number>();

/**
 * Fail the site's import runs whose ECS task has stopped. Call it wherever the
 * import status is read. It returns how many runs it failed. It does nothing
 * off AWS, and it never throws, so a lookup problem cannot break the page that
 * asked.
 */
export async function failDeadImports(db: Database, siteId: string): Promise<number> {
  if (!process.env.ECS_CLUSTER) return 0;
  const now = Date.now();
  const last = checkedAt.get(siteId);
  if (last !== undefined && now - last < CHECK_INTERVAL_MS) return 0;
  checkedAt.set(siteId, now);
  try {
    return await failDeadImportRuns({ db, siteId, lookup: describeImportTask, now });
  } catch (error) {
    failureLogger("web").warn({ err: error, siteId }, "could not check the import task");
    return 0;
  }
}
