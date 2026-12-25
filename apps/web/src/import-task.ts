import {
  CreateMicrovmAuthTokenCommand,
  GetMicrovmCommand,
  LambdaMicrovmsClient,
  ListMicrovmsCommand,
  type ListMicrovmsCommandOutput,
  RunMicrovmCommand,
  TerminateMicrovmCommand
} from "@aws-sdk/client-lambda-microvms";
import { and, eq, isNotNull, or } from "drizzle-orm";
import { failureLogger } from "@flagstage/config";
import { importRun, type Database } from "@flagstage/db";
import { failDeadImportRuns, type ImportTaskState } from "@flagstage/importer";

const lifetime = 28_800;
const client = new LambdaMicrovmsClient({});
const missing = (error: unknown) =>
  error instanceof Error && error.name === "ResourceNotFoundException";

async function terminate(microvmIdentifier: string) {
  try {
    await client.send(new TerminateMicrovmCommand({ microvmIdentifier }));
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

export async function launchImport(
  db: Database,
  imageIdentifier: string,
  runId: string,
  environment: { name: string; value: string }[]
) {
  const { IMPORT_CONNECTOR, IMPORT_ROLE, IMPORT_VERSION, IMPORT_INGRESS, IMPORT_LOG_GROUP } =
    process.env;
  if (!IMPORT_CONNECTOR || !IMPORT_ROLE || !IMPORT_VERSION || !IMPORT_INGRESS || !IMPORT_LOG_GROUP)
    throw new Error("Incomplete MicroVM configuration");
  const launched = await client.send(
    new RunMicrovmCommand({
      imageIdentifier,
      imageVersion: IMPORT_VERSION,
      executionRoleArn: IMPORT_ROLE,
      clientToken: runId,
      egressNetworkConnectors: [IMPORT_CONNECTOR],
      ingressNetworkConnectors: [IMPORT_INGRESS],
      logging: { cloudWatch: { logGroup: IMPORT_LOG_GROUP, logStream: runId } },
      maximumDurationInSeconds: lifetime,
      // Background crawls receive no endpoint traffic after the initial POST.
      idlePolicy: {
        maxIdleDurationSeconds: lifetime,
        suspendedDurationSeconds: 60,
        autoResumeEnabled: false
      }
    })
  );
  const { microvmId } = launched;
  if (!microvmId) throw new Error("Missing MicroVM ID");
  const microvmIdentifier = microvmId;
  try {
    const saved = await db
      .update(importRun)
      .set({ taskArn: microvmId })
      .where(and(eq(importRun.id, runId), eq(importRun.status, "queued")))
      .returning({ id: importRun.id });
    if (!saved.length) {
      // An idempotent RunMicrovm retry may have returned an already active worker.
      const [existing] = await db
        .select({ id: importRun.taskArn })
        .from(importRun)
        .where(eq(importRun.id, runId));
      if (existing?.id === microvmId) return;
      throw new Error("Import no longer queued");
    }
    let current = launched;
    for (let attempt = 0; current.state === "PENDING" && attempt < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      current = await client.send(new GetMicrovmCommand({ microvmIdentifier }));
    }
    if (!current.endpoint || current.state !== "RUNNING") throw new Error("MicroVM did not start");
    const endpoint = current.endpoint;
    const { authToken } = await client.send(
      new CreateMicrovmAuthTokenCommand({
        microvmIdentifier,
        expirationInMinutes: 5,
        allowedPorts: [{ port: 8080 }]
      })
    );
    const token = authToken?.["X-aws-proxy-auth"];
    if (!token) throw new Error("Missing MicroVM authorization");
    const url = new URL("/import", endpoint.includes("://") ? endpoint : "https://" + endpoint);
    if (url.protocol !== "https:") throw new Error("Invalid MicroVM endpoint");
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: { "X-aws-proxy-auth": token, "Content-Type": "application/json" },
          body: JSON.stringify({
            microvmId,
            environment: Object.fromEntries(environment.map(({ name, value }) => [name, value]))
          })
        });
        if (response.status === 202) return;
        if (response.status < 500) break;
      } catch {
        // The reply can be lost after acceptance. The worker deduplicates by run.
      }
      if (attempt === 2) break;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
    // All responses can be lost, including after the worker has finished.
    // Its atomic queued-to-running claim is also proof of acceptance.
    const [run] = await db
      .select({ status: importRun.status, worker: importRun.taskArn })
      .from(importRun)
      .where(eq(importRun.id, runId));
    if (run?.worker === microvmId && run.status !== "queued") return;
    throw new Error("MicroVM did not acknowledge import");
  } catch (error) {
    await terminate(microvmId).catch((err) =>
      failureLogger("web").warn({ err, runId }, "MicroVM cleanup pending")
    );
    throw error;
  }
}

export async function describeImportTask(microvmIdentifier: string): Promise<ImportTaskState> {
  if (microvmIdentifier.startsWith("arn:")) return { state: "missing" };
  try {
    const { state, stateReason } = await client.send(new GetMicrovmCommand({ microvmIdentifier }));
    if (state === "RUNNING" || state === "PENDING") return { state: "running" };
    if (!state) throw new Error("Missing MicroVM state");
    if (state === "SUSPENDED" || state === "SUSPENDING") await terminate(microvmIdentifier);
    return { state: "stopped", reason: stateReason ?? state };
  } catch (error) {
    if (missing(error)) return { state: "missing" };
    throw error;
  }
}

// A crashed dispatcher can leave a queued row even before recording a worker.
// A crashed worker can leave a terminal row before its termination request.
export async function reconcileImports(db: Database) {
  const rows = await db
    .select({
      id: importRun.id,
      siteId: importRun.siteId,
      status: importRun.status,
      updatedAt: importRun.updatedAt,
      task: importRun.taskArn
    })
    .from(importRun)
    .where(or(isNotNull(importRun.taskArn), eq(importRun.status, "queued")));
  const grace = 10 * 60_000;
  const cutoff = Date.now() - grace;
  const recorded = new Set(rows.map((row) => row.task));
  const checked = new Set<string>();
  for (const row of rows) {
    try {
      if (row.status === "running" || row.status === "queued") {
        if (checked.has(row.siteId)) continue;
        checked.add(row.siteId);
        await failDeadImportRuns({
          db,
          siteId: row.siteId,
          lookup: describeImportTask,
          abandonQueuedAfterMs: grace
        });
      } else if (row.task && row.updatedAt.getTime() < cutoff) {
        // The worker normally terminates itself after notifications and capture cleanup.
        if (!row.task.startsWith("arn:")) await terminate(row.task);
        await db
          .update(importRun)
          .set({ taskArn: null })
          .where(and(eq(importRun.id, row.id), eq(importRun.taskArn, row.task)));
      }
    } catch (err) {
      failureLogger("web").warn({ err, runId: row.id }, "Could not reconcile import");
    }
  }
  // Recover a launch whose response was lost before the database write.
  const imageIdentifier = process.env.IMPORT_IMAGE;
  if (!imageIdentifier) return;
  let nextToken: string | undefined;
  do {
    const page: ListMicrovmsCommandOutput = await client.send(
      new ListMicrovmsCommand({ imageIdentifier, nextToken })
    );
    for (const vm of page.items ?? []) {
      if (
        vm.imageArn === imageIdentifier &&
        vm.microvmId &&
        !recorded.has(vm.microvmId) &&
        vm.startedAt &&
        vm.startedAt.getTime() < cutoff &&
        vm.state !== "TERMINATED" &&
        vm.state !== "TERMINATING"
      ) {
        await terminate(vm.microvmId);
      }
    }
    nextToken = page.nextToken;
  } while (nextToken);
}

const checkedAt = new Map<string, number>();
export async function failDeadImports(db: Database, siteId: string): Promise<number> {
  if (!process.env.IMPORT_IMAGE) return 0;
  const now = Date.now();
  const last = checkedAt.get(siteId);
  if (last !== undefined && now - last < 30_000) return 0;
  checkedAt.set(siteId, now);
  try {
    return await failDeadImportRuns({ db, siteId, lookup: describeImportTask, now });
  } catch (error) {
    failureLogger("web").warn({ err: error, siteId }, "could not check the import task");
    return 0;
  }
}
