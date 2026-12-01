import { z } from "zod";

/**
 * Platform importer settings. One database row, not an environment variable.
 *
 * `decisionModel.provider` stays a single literal so a later provider (another
 * decision model) is a new branch on this object. Fallback page size and the
 * newest-first redirect policy are further fields on the same record.
 *
 * Claude Haiku 4.5 on Bedrock is called through the Converse API
 * (`bedrock-runtime`). That endpoint does not accept the bare model id. It
 * requires a geo or global inference profile. The global profile is the
 * default because it can be invoked from any source region.
 */
export const DEFAULT_DECISION_MODEL_ID = "global.anthropic.claude-haiku-4-5-20251001-v1:0";

/** Matches the threshold the importer used before this setting existed. */
export const DEFAULT_DECISION_CONFIDENCE_THRESHOLD = 0.6;

/** Default page cap for an import. A platform setting, not an environment variable. */
export const DEFAULT_IMPORT_MAX_PAGES = 5_000;

/** Default asset cap for an import. A platform setting, not an environment variable. */
export const DEFAULT_IMPORT_MAX_ASSETS = 20_000;

/** Largest page cap an import may use, from Admin settings, the environment, or the CLI. */
export const MAX_IMPORT_MAX_PAGES = 1_000_000;

/** Largest asset cap an import may use, from Admin settings, the environment, or the CLI. */
export const MAX_IMPORT_MAX_ASSETS = 10_000_000;

/**
 * Milliseconds the importer leaves between two requests to the site it imports,
 * across all of its workers. 200 is at most 5 requests a second.
 */
export const DEFAULT_IMPORT_HOST_INTERVAL_MS = 200;

/** Longest interval an import may use. Zero turns the pacing off. */
export const MAX_IMPORT_HOST_INTERVAL_MS = 60_000;

/** The pause an import uses: the stored setting, or 200 when none is stored. */
export function effectiveHostIntervalMs(settings: { hostIntervalMs: number | null }): number {
  return settings.hostIntervalMs ?? DEFAULT_IMPORT_HOST_INTERVAL_MS;
}

/** Largest render concurrency the importer honors. Matches the browser renderer's own clamp. */
export const MAX_IMPORT_RENDER_CONCURRENCY = 16;

/** Bounds for the render idle wait, in milliseconds. */
export const MIN_IMPORT_RENDER_IDLE_MS = 1_000;
export const MAX_IMPORT_RENDER_IDLE_MS = 60_000;

function range(from: number, to: number, step: number): number[] {
  const sizes: number[] = [];
  for (let size = from; size <= to; size += step) sizes.push(size);
  return sizes;
}

/**
 * The CPU and memory pairs Fargate accepts, in CPU units and MiB (Linux tasks).
 * `memory` lists every valid size for that CPU.
 */
export const FARGATE_TASK_SIZES: ReadonlyArray<{ cpu: number; memory: readonly number[] }> = [
  { cpu: 256, memory: [512, 1024, 2048] },
  { cpu: 512, memory: range(1024, 4096, 1024) },
  { cpu: 1024, memory: range(2048, 8192, 1024) },
  { cpu: 2048, memory: range(4096, 16384, 1024) },
  { cpu: 4096, memory: range(8192, 30720, 1024) },
  { cpu: 8192, memory: range(16384, 61440, 4096) },
  { cpu: 16384, memory: range(32768, 122880, 8192) }
];

/** True when Fargate accepts this CPU (units) and memory (MiB) pair. */
export function isFargateTaskSize(cpu: number, memory: number): boolean {
  return FARGATE_TASK_SIZES.some((size) => size.cpu === cpu && size.memory.includes(memory));
}

export const decisionModelSchema = z
  .object({
    provider: z.literal("bedrock"),
    modelId: z.string().trim().min(1).max(256)
  })
  .strict();

/**
 * `null` on `hostIntervalMs` means the code default, `DEFAULT_IMPORT_HOST_INTERVAL_MS`.
 * `null` on the four import task settings means the deployment's own value:
 * the task definition's size, and `IMPORT_RENDER_CONCURRENCY` and
 * `IMPORT_RENDER_TIMEOUT_MS` on the task. They are RunTask overrides, so they
 * change the AWS import task only.
 */
const importerSettingsFields = z
  .object({
    decisionModel: decisionModelSchema,
    decisionEnabled: z.boolean(),
    decisionConfidenceThreshold: z.number().min(0).max(1),
    maxPages: z.number().int().positive().max(MAX_IMPORT_MAX_PAGES),
    maxAssets: z.number().int().positive().max(MAX_IMPORT_MAX_ASSETS),
    disabledImporters: z.array(z.string().trim().min(1).max(64)).max(64),
    hostIntervalMs: z.number().int().min(0).max(MAX_IMPORT_HOST_INTERVAL_MS).nullable(),
    importTaskCpu: z.number().int().nullable(),
    importTaskMemory: z.number().int().nullable(),
    importRenderConcurrency: z.number().int().min(1).max(MAX_IMPORT_RENDER_CONCURRENCY).nullable(),
    importRenderIdleMs: z
      .number()
      .int()
      .min(MIN_IMPORT_RENDER_IDLE_MS)
      .max(MAX_IMPORT_RENDER_IDLE_MS)
      .nullable()
  })
  .strict();

export const importerSettingsSchema = importerSettingsFields.superRefine((value, ctx) => {
  const { importTaskCpu: cpu, importTaskMemory: memory } = value;
  if ((cpu === null) !== (memory === null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [cpu === null ? "importTaskCpu" : "importTaskMemory"],
      message: "Set the import task CPU and memory together, or leave both unset."
    });
  } else if (cpu !== null && memory !== null && !isFargateTaskSize(cpu, memory)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["importTaskMemory"],
      message: `${cpu} CPU units with ${memory} MiB is not a Fargate size. Pick a memory size that CPU supports.`
    });
  }
});

export const importerSettingsPatchSchema = importerSettingsFields
  .partial()
  .strict()
  .refine((value) => Object.values(value).some((item) => item !== undefined), {
    message: "Change at least one importer setting."
  });

export type DecisionModel = z.infer<typeof decisionModelSchema>;
export type ImporterSettings = z.infer<typeof importerSettingsSchema>;
export type ImporterSettingsPatch = z.infer<typeof importerSettingsPatchSchema>;

export function defaultImporterSettings(): ImporterSettings {
  return {
    decisionModel: { provider: "bedrock", modelId: DEFAULT_DECISION_MODEL_ID },
    decisionEnabled: true,
    decisionConfidenceThreshold: DEFAULT_DECISION_CONFIDENCE_THRESHOLD,
    maxPages: DEFAULT_IMPORT_MAX_PAGES,
    maxAssets: DEFAULT_IMPORT_MAX_ASSETS,
    disabledImporters: [],
    hostIntervalMs: null,
    importTaskCpu: null,
    importTaskMemory: null,
    importRenderConcurrency: null,
    importRenderIdleMs: null
  };
}

export function formatImporterSettingsIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "settings";
      return `- ${path}: ${issue.message}`;
    })
    .join("\n");
}
