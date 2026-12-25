import { eq } from "drizzle-orm";

import { emitFailure, failureLogger, loadConfig } from "@flagstage/config";
import { changeRequest, site, snapshot, type Database } from "@flagstage/db";
import { approveImport } from "@flagstage/importer";
import { approveChange } from "@flagstage/agent";
import {
  PublishFailure,
  enqueuePublish,
  ensureOutput,
  executePublishRun,
  finishPublishRun,
  notePublishChecks,
  recordPublish,
  reviewStoredPublish,
  rollbackTo,
  swapLive,
  syncSiteLive,
  writeHostMap,
  type EnqueueOutcome,
  type PublishInput,
  type PublishKind,
  type PublishOutcome,
  type PublishRunRow,
  type StepRunner
} from "@flagstage/publish";
import { createBlobStore, livePrefix } from "@flagstage/storage";
import { t } from "@flagstage/ui/messages";

import { editor } from "./dispatch";
import { database } from "./database";
import {
  edgeRulesCheck,
  invalidateLive,
  publishEdgeRedirects,
  publishHostMap
} from "./publish-edge";
import { isPublishStep, publishStepLabel } from "./publish-steps";
import { liveHost } from "./site-host";

type Context = {
  db: Database;
  run: PublishRunRow;
  step: StepRunner;
  found: typeof site.$inferSelect;
  host: string;
  input: PublishInput;
};

function hostMapFileFor(): string {
  return `${loadConfig().FS_STORAGE_DIR}/hostmap.json`;
}

/** The edge host map write and the edge rule sync that follows it. A failure fails the publish. */
async function updateHostMap(context: Context, prefix: string | undefined): Promise<void> {
  await context.step("host-map", async () => {
    try {
      await publishHostMap(context.host, prefix, context.found.id);
    } catch (error) {
      throw new PublishFailure(t("sites.hostmapFailed"), { cause: error });
    }
  });
}

/**
 * The snapshot and change request ids come from forms, and the code that
 * publishes them looks them up by id alone. A run only publishes what belongs
 * to its own site.
 */
async function snapshotOfSite(db: Database, siteId: string, snapshotId: string) {
  const rows = await db
    .select({ siteId: snapshot.siteId })
    .from(snapshot)
    .where(eq(snapshot.id, snapshotId))
    .limit(1);
  return rows[0]?.siteId === siteId;
}

async function changeOfSite(db: Database, siteId: string, changeRequestId: string) {
  const rows = await db
    .select({ siteId: changeRequest.siteId })
    .from(changeRequest)
    .where(eq(changeRequest.id, changeRequestId))
    .limit(1);
  return rows[0]?.siteId === siteId;
}

async function goLive(context: Context): Promise<PublishOutcome> {
  const { db, step, found, host } = context;
  const snapshotId = context.input.snapshotId ?? "";
  if (!(await snapshotOfSite(db, found.id, snapshotId))) {
    return { status: "failed", error: t("publish.changed") };
  }
  const config = loadConfig();
  await step("edge-redirects", () => publishEdgeRedirects(found.id, host));
  const published = await approveImport({
    db,
    store: createBlobStore(config),
    siteId: found.id,
    snapshotId,
    host,
    hostMapPath: hostMapFileFor(),
    invalidate: (sync) => step("invalidate-cdn", () => invalidateLive(sync)),
    beforeLive: edgeRulesCheck(found.id, host),
    step,
    holdStatus: true
  });
  if (!published.ok) return { status: "blocked", error: t("publish.blocked") };
  await updateHostMap(context, published.publicPrefix);
  return { status: "succeeded" };
}

async function publishDraft(context: Context): Promise<PublishOutcome> {
  const { db, step, found, host } = context;
  const snapshotId = context.input.snapshotId ?? "";
  const config = loadConfig();
  const store = createBlobStore(config);
  const expected = found.currentSnapshotId;
  const rows = await db.select().from(snapshot).where(eq(snapshot.id, snapshotId)).limit(1);
  const draft = rows[0];
  if (!expected || !draft || found.draftSnapshotId !== snapshotId) {
    return { status: "failed", error: t("publish.changed") };
  }
  const previousRows = await db.select().from(snapshot).where(eq(snapshot.id, expected)).limit(1);
  const previousStoragePrefix = previousRows[0]?.storagePrefix;
  await step("build-output", () =>
    ensureOutput({
      store,
      siteId: found.id,
      storagePrefix: draft.storagePrefix,
      previousStoragePrefix
    })
  );
  await step("review", async () => {
    const checks = await reviewStoredPublish({
      store,
      storagePrefix: draft.storagePrefix,
      previousStoragePrefix,
      mode: "later"
    });
    await notePublishChecks(db, found.id, checks);
  });
  const check = edgeRulesCheck(found.id, host);
  if (check) await step("edge-rules", () => check(draft.storagePrefix));
  await step("edge-redirects", () => publishEdgeRedirects(found.id, host));
  const swapped = await step("switch", async () => {
    if (!(await swapLive(db, found.id, expected, snapshotId))) return false;
    await recordPublish({
      db,
      siteId: found.id,
      fromSnapshotId: expected,
      toSnapshotId: snapshotId,
      actorUserId: context.run.actorUserId ?? "",
      kind: "publish"
    });
    return true;
  });
  if (!swapped) return { status: "failed", error: t("publish.changed") };
  const live = await step("sync-live", () =>
    syncSiteLive(db, store, found.id, (sync) => step("invalidate-cdn", () => invalidateLive(sync)))
  );
  writeHostMap(hostMapFileFor(), host, live.publicPrefix);
  await updateHostMap(context, live.publicPrefix);
  return { status: "succeeded" };
}

async function publishChange(context: Context): Promise<PublishOutcome> {
  const { db, step, found, host, run } = context;
  const changeRequestId = context.input.changeRequestId ?? "";
  if (!run.actorUserId || !(await changeOfSite(db, found.id, changeRequestId))) {
    return { status: "failed", error: t("publish.changed") };
  }
  const config = loadConfig();
  await step("edge-redirects", () => publishEdgeRedirects(found.id, host));
  const published = await approveChange({
    db,
    store: createBlobStore(config),
    changeRequestId,
    actorUserId: run.actorUserId,
    host,
    hostMapPath: hostMapFileFor(),
    runner: editor(),
    appOrigin: config.APP_URL,
    invalidate: (sync) => step("invalidate-cdn", () => invalidateLive(sync)),
    beforeLive: edgeRulesCheck(found.id, host),
    step
  });
  if (!published.ok) return { status: "failed", error: published.reason };
  await updateHostMap(context, published.publicPrefix);
  return { status: "succeeded" };
}

async function restoreVersion(context: Context): Promise<PublishOutcome> {
  const { db, step, found, host, run } = context;
  const snapshotId = context.input.snapshotId ?? "";
  if (!(await snapshotOfSite(db, found.id, snapshotId))) {
    return { status: "failed", error: t("publish.changed") };
  }
  const store = createBlobStore(loadConfig());
  const rolled = await step("switch", () =>
    rollbackTo({
      db,
      siteId: found.id,
      toSnapshotId: snapshotId,
      actorUserId: run.actorUserId ?? "",
      host,
      hostMapPath: hostMapFileFor(),
      prefix: livePrefix(found.id)
    })
  );
  // Restoring the version that is already live repairs a sync that failed after the pointer moved.
  const repair = found.currentSnapshotId === snapshotId;
  if (!rolled.ok && !repair) return { status: "failed", error: rolled.reason };
  const live = await step("sync-live", () =>
    syncSiteLive(db, store, found.id, (sync) => step("invalidate-cdn", () => invalidateLive(sync)))
  );
  await updateHostMap(context, live.publicPrefix);
  return { status: "succeeded" };
}

/** Write the live site's address at the edge again, for a site whose publish stopped at that phase. */
async function remapHost(context: Context): Promise<PublishOutcome> {
  const { found, host } = context;
  if (!found.currentSnapshotId) return { status: "failed", error: t("publish.notLive") };
  const prefix = livePrefix(found.id);
  writeHostMap(hostMapFileFor(), host, prefix);
  await updateHostMap(context, prefix);
  return { status: "succeeded" };
}

const WORK: Record<PublishKind, (context: Context) => Promise<PublishOutcome>> = {
  "go-live": goLive,
  draft: publishDraft,
  change: publishChange,
  restore: restoreVersion,
  "host-map": remapHost
};

/**
 * Run a queued publish in this process. Each phase is timed and logged with the
 * site id, so a slow one shows in the container logs. A failure ends the run
 * as failed with a message the overview shows, and the site keeps serving what
 * it served before whenever the failure came before the switch.
 */
export async function runPublishJob(runId: string): Promise<void> {
  const db = database();
  const log = failureLogger("web");
  const execution = await executePublishRun({
    db,
    runId,
    log,
    describeFailure: (step) =>
      step && isPublishStep(step)
        ? t("publish.failedAt").replace("{step}", publishStepLabel(step))
        : t("publish.failed"),
    work: async ({ run, step }) => {
      const rows = await db.select().from(site).where(eq(site.id, run.siteId)).limit(1);
      const found = rows[0];
      if (!found) return { status: "failed", error: t("publish.changed") };
      const kind = run.kind as PublishKind;
      if (!WORK[kind]) return { status: "failed", error: t("publish.failed") };
      return WORK[kind]({
        db,
        run,
        step,
        found,
        host: liveHost(found.slug),
        input: (run.input ?? {}) as PublishInput
      });
    }
  });
  if (execution?.error) {
    emitFailure(
      log,
      "publish",
      { err: execution.error, siteId: execution.run.siteId, runId, kind: execution.run.kind },
      "publish failed"
    );
  }
}

/** Start a queued run without waiting for it. The overview polls the run row for progress. */
export function startPublish(runId: string): void {
  runPublishJob(runId).catch((error: unknown) => {
    emitFailure(failureLogger("web"), "publish", { err: error, runId }, "publish job crashed");
  });
}

/**
 * Record a publish and start it. Returns as soon as the run is recorded.
 * A repeat of the publish that is already going is coalesced into that run, and
 * a different publish for the same site is refused as busy.
 */
export async function requestPublish(input: {
  siteId: string;
  kind: PublishKind;
  input?: PublishInput;
  actorUserId: string;
}): Promise<EnqueueOutcome> {
  const queued = await enqueuePublish({ db: database(), ...input });
  if (!queued.ok || queued.coalesced) return queued;
  const taskDefinition = process.env.PUBLISH_TASK_DEFINITION;
  if (!taskDefinition) {
    startPublish(queued.runId);
    return queued;
  }
  try {
    const { ECSClient, RunTaskCommand } = await import("@aws-sdk/client-ecs");
    const result = await new ECSClient({}).send(
      new RunTaskCommand({
        cluster: process.env.ECS_CLUSTER,
        taskDefinition,
        launchType: "FARGATE",
        clientToken: queued.runId,
        networkConfiguration: {
          awsvpcConfiguration: {
            subnets: (process.env.IMPORT_SUBNETS ?? "").split(","),
            securityGroups: (process.env.IMPORT_SECURITY_GROUPS ?? "").split(","),
            assignPublicIp: "ENABLED"
          }
        },
        overrides: {
          containerOverrides: [{ name: "publish", command: ["publish", queued.runId] }]
        }
      })
    );
    if (!result.tasks?.length) throw new Error(result.failures?.[0]?.reason ?? "No task started");
  } catch (error) {
    emitFailure(
      failureLogger("web"),
      "publish",
      { err: error, runId: queued.runId },
      "publish dispatch failed"
    );
    await finishPublishRun(database(), queued.runId, {
      status: "failed",
      error: t("publish.failed")
    });
  }
  return queued;
}
