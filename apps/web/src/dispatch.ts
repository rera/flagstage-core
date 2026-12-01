import { buildAgentEnv, postMessage, skillsDirectory, subprocessRunner } from "@flagstage/agent";
import { emitFailure, failureLogger, loadConfig, type ImporterSettings } from "@flagstage/config";
import { getImporterSettings } from "@flagstage/core";
import { getDb, importRun } from "@flagstage/db";
import {
  capOverridesFromConfig,
  hostIntervalFromConfig,
  renderOptionsFromConfig,
  runImport
} from "@flagstage/importer";
import { invalidateLive } from "@flagstage/publish";
import { createBlobStore } from "@flagstage/storage";
import { eq } from "drizzle-orm";

export function editor() {
  const config = loadConfig();
  const region = process.env.AWS_REGION ?? config.product?.region ?? config.S3_REGION;
  return subprocessRunner({
    env: buildAgentEnv({
      ...process.env,
      AWS_REGION: region,
      AWS_DEFAULT_REGION: process.env.AWS_DEFAULT_REGION ?? region,
      AGENT_MODEL: config.AGENT_MODEL,
      AI_MODEL_SMALL: config.AI_MODEL_SMALL
    }),
    timeoutMs: Math.min(config.AGENT_TIMEOUT_SEC * 1000, 14 * 60 * 1000),
    skillsDir: skillsDirectory
  });
}

type ImportJob = {
  siteId: string;
  runId: string;
  sourceUrl: string;
  source?: string;
};

type ImportTaskSettings = Pick<
  ImporterSettings,
  "importTaskCpu" | "importTaskMemory" | "importRenderConcurrency" | "importRenderIdleMs"
>;

export function importTaskEnvironment(job: ImportJob, settings?: ImportTaskSettings) {
  return [
    { name: "IMPORT_SITE_ID", value: job.siteId },
    { name: "IMPORT_RUN_ID", value: job.runId },
    { name: "SOURCE_URL", value: job.sourceUrl },
    ...(job.source ? [{ name: "IMPORT_SOURCE", value: job.source }] : []),
    ...(settings?.importRenderConcurrency == null
      ? []
      : [{ name: "IMPORT_RENDER_CONCURRENCY", value: String(settings.importRenderConcurrency) }]),
    ...(settings?.importRenderIdleMs == null
      ? []
      : [{ name: "IMPORT_RENDER_TIMEOUT_MS", value: String(settings.importRenderIdleMs) }])
  ];
}

/**
 * RunTask overrides for the import task. A setting that is unset adds nothing,
 * so the task runs at the task definition's size and environment. The task
 * definition sets no container-level CPU or memory, so the task-level values
 * are not checked against a reservation. Fargate rejects an invalid pair, and
 * the settings only hold valid ones.
 */
export function importTaskOverrides(job: ImportJob, settings?: ImportTaskSettings) {
  return {
    ...(settings?.importTaskCpu != null && settings.importTaskMemory != null
      ? { cpu: String(settings.importTaskCpu), memory: String(settings.importTaskMemory) }
      : {}),
    containerOverrides: [{ name: "import", environment: importTaskEnvironment(job, settings) }]
  };
}

export async function startImport(job: ImportJob) {
  const cluster = process.env.ECS_CLUSTER;
  const taskDefinition = process.env.IMPORT_TASK_DEFINITION;
  if (cluster && taskDefinition) {
    const { ECSClient, RunTaskCommand } = await import("@aws-sdk/client-ecs");
    const subnets = (process.env.IMPORT_SUBNETS ?? "").split(",").filter(Boolean);
    const securityGroups = (process.env.IMPORT_SECURITY_GROUPS ?? "").split(",").filter(Boolean);
    const db = getDb(loadConfig().DATABASE_URL);
    const settings = await getImporterSettings(db);
    const started = await new ECSClient({}).send(
      new RunTaskCommand({
        cluster,
        taskDefinition,
        launchType: "FARGATE",
        networkConfiguration: {
          awsvpcConfiguration: { subnets, securityGroups, assignPublicIp: "ENABLED" }
        },
        overrides: importTaskOverrides(job, settings)
      })
    );
    if ((started.tasks ?? []).length === 0) {
      const reasons = (started.failures ?? []).map((failure) => failure.reason).filter(Boolean);
      throw new Error(
        `The import task did not start${reasons.length > 0 ? `: ${reasons.join(", ")}` : ""}.`
      );
    }
    const taskArn = started.tasks?.[0]?.taskArn;
    if (taskArn) {
      await db
        .update(importRun)
        .set({ taskArn })
        .where(eq(importRun.id, job.runId))
        .catch((error: unknown) =>
          emitFailure(
            failureLogger("web"),
            "import",
            { err: error, siteId: job.siteId, importRunId: job.runId },
            "could not record the import task"
          )
        );
    }
    return;
  }
  const config = loadConfig();
  const region =
    process.env.AWS_REGION ??
    process.env.AWS_DEFAULT_REGION ??
    config.product?.region ??
    config.S3_REGION ??
    "";
  void runImport({
    db: getDb(config.DATABASE_URL),
    store: createBlobStore(config),
    siteId: job.siteId,
    importRunId: job.runId,
    sourceUrl: job.sourceUrl,
    appOrigin: config.APP_URL,
    region,
    source: job.source,
    secretKey: config.BETTER_AUTH_SECRET,
    caps: { maxDepth: config.IMPORT_MAX_DEPTH },
    capOverrides: capOverridesFromConfig(config),
    hostIntervalMs: hostIntervalFromConfig(config),
    render: renderOptionsFromConfig(config)
  }).catch((error: unknown) => {
    emitFailure(
      failureLogger("web"),
      "import",
      { err: error, siteId: job.siteId },
      "import failed"
    );
  });
}

export async function startTurn(job: {
  siteId: string;
  userId: string;
  body: string;
  continuation?: boolean;
}) {
  const functionName = process.env.LAMBDA_FUNCTION_NAME;
  if (functionName) {
    const { LambdaClient, InvokeCommand } = await import("@aws-sdk/client-lambda");
    await new LambdaClient({}).send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: "Event",
        Payload: Buffer.from(JSON.stringify(job))
      })
    );
    return;
  }
  const config = loadConfig();
  void postMessage({
    db: getDb(config.DATABASE_URL),
    store: createBlobStore(config),
    siteId: job.siteId,
    userId: job.userId,
    body: job.body,
    appOrigin: config.APP_URL,
    userRecorded: true,
    continuation: job.continuation,
    deadlineMs: Date.now() + 14 * 60 * 1000,
    runner: editor(),
    invalidate: (sync) =>
      invalidateLive({ distributionId: config.CLOUDFRONT_DISTRIBUTION_ID, sync })
  })
    .then((result) => {
      if (result.continue) return startTurn({ ...job, continuation: true });
      return undefined;
    })
    .catch((error: unknown) => {
      emitFailure(
        failureLogger("web"),
        "chat",
        { err: error, siteId: job.siteId },
        "chat turn failed"
      );
    });
}
