import {
  defaultImporterSettings,
  formatImporterSettingsIssues,
  importerSettingsPatchSchema,
  importerSettingsSchema,
  type ImporterSettings,
  type ImporterSettingsPatch
} from "@flagstage/config";
import { importerSettings, type Database } from "@flagstage/db";
import { eq } from "drizzle-orm";

import { can, type Principal } from "./policy";

/** Singleton row. Absent means the typed defaults. */
export const IMPORTER_SETTINGS_ID = "platform";

export class ImporterSettingsError extends Error {
  readonly code: "forbidden" | "invalid";

  constructor(code: "forbidden" | "invalid", message: string) {
    super(message);
    this.name = "ImporterSettingsError";
    this.code = code;
  }
}

/**
 * The importer's knobs. A missing row returns the defaults: decision calls on,
 * Claude Haiku 4.5 on Bedrock, confidence threshold 0.6, 5,000 pages, 20,000
 * assets. The pause between requests to the imported site is unset, which is
 * 200 ms in code. The import task size and render settings are unset too, which
 * leaves the deployment's own values.
 */
export async function getImporterSettings(db: Database): Promise<ImporterSettings> {
  const rows = await db
    .select()
    .from(importerSettings)
    .where(eq(importerSettings.id, IMPORTER_SETTINGS_ID))
    .limit(1);
  const row = rows[0];
  if (!row) return defaultImporterSettings();
  const parsed = importerSettingsSchema.safeParse({
    decisionModel: row.decisionModel,
    decisionEnabled: row.decisionEnabled,
    decisionConfidenceThreshold: row.decisionConfidenceThreshold,
    maxPages: row.maxPages,
    maxAssets: row.maxAssets,
    disabledImporters: row.disabledImporters ?? [],
    hostIntervalMs: row.hostIntervalMs,
    importTaskCpu: row.importTaskCpu,
    importTaskMemory: row.importTaskMemory,
    importRenderConcurrency: row.importRenderConcurrency,
    importRenderIdleMs: row.importRenderIdleMs
  });
  if (!parsed.success) {
    throw new ImporterSettingsError(
      "invalid",
      `Invalid importer settings:\n${formatImporterSettingsIssues(parsed.error)}`
    );
  }
  return parsed.data;
}

/**
 * Replace the platform importer settings. Platform admins only (`org.manage`).
 * The patch is validated and merged onto the current row. The admin importer
 * page calls this.
 */
export async function updateImporterSettings(
  db: Database,
  actor: Principal,
  patch: ImporterSettingsPatch
): Promise<ImporterSettings> {
  if (!can(actor, "org.manage")) {
    throw new ImporterSettingsError(
      "forbidden",
      "Only a platform admin can change importer settings."
    );
  }
  const parsed = importerSettingsPatchSchema.safeParse(patch);
  if (!parsed.success) {
    throw new ImporterSettingsError(
      "invalid",
      `Invalid importer settings:\n${formatImporterSettingsIssues(parsed.error)}`
    );
  }
  const current = await getImporterSettings(db);
  const patched = parsed.data;
  const merged = importerSettingsSchema.safeParse({
    decisionModel: patched.decisionModel ?? current.decisionModel,
    decisionEnabled: patched.decisionEnabled ?? current.decisionEnabled,
    decisionConfidenceThreshold:
      patched.decisionConfidenceThreshold ?? current.decisionConfidenceThreshold,
    maxPages: patched.maxPages ?? current.maxPages,
    maxAssets: patched.maxAssets ?? current.maxAssets,
    disabledImporters: patched.disabledImporters ?? current.disabledImporters,
    hostIntervalMs:
      patched.hostIntervalMs === undefined ? current.hostIntervalMs : patched.hostIntervalMs,
    // null clears a setting back to the deployment's value, so it is not `??`.
    importTaskCpu:
      patched.importTaskCpu === undefined ? current.importTaskCpu : patched.importTaskCpu,
    importTaskMemory:
      patched.importTaskMemory === undefined ? current.importTaskMemory : patched.importTaskMemory,
    importRenderConcurrency:
      patched.importRenderConcurrency === undefined
        ? current.importRenderConcurrency
        : patched.importRenderConcurrency,
    importRenderIdleMs:
      patched.importRenderIdleMs === undefined
        ? current.importRenderIdleMs
        : patched.importRenderIdleMs
  });
  if (!merged.success) {
    throw new ImporterSettingsError(
      "invalid",
      `Invalid importer settings:\n${formatImporterSettingsIssues(merged.error)}`
    );
  }
  const next = merged.data;
  const now = new Date();
  await db
    .insert(importerSettings)
    .values({
      id: IMPORTER_SETTINGS_ID,
      decisionModel: next.decisionModel,
      decisionEnabled: next.decisionEnabled,
      decisionConfidenceThreshold: next.decisionConfidenceThreshold,
      maxPages: next.maxPages,
      maxAssets: next.maxAssets,
      disabledImporters: next.disabledImporters,
      hostIntervalMs: next.hostIntervalMs,
      importTaskCpu: next.importTaskCpu,
      importTaskMemory: next.importTaskMemory,
      importRenderConcurrency: next.importRenderConcurrency,
      importRenderIdleMs: next.importRenderIdleMs,
      updatedAt: now,
      updatedBy: actor.id
    })
    .onConflictDoUpdate({
      target: importerSettings.id,
      set: {
        decisionModel: next.decisionModel,
        decisionEnabled: next.decisionEnabled,
        decisionConfidenceThreshold: next.decisionConfidenceThreshold,
        maxPages: next.maxPages,
        maxAssets: next.maxAssets,
        disabledImporters: next.disabledImporters,
        hostIntervalMs: next.hostIntervalMs,
        importTaskCpu: next.importTaskCpu,
        importTaskMemory: next.importTaskMemory,
        importRenderConcurrency: next.importRenderConcurrency,
        importRenderIdleMs: next.importRenderIdleMs,
        updatedAt: now,
        updatedBy: actor.id
      }
    });
  return next;
}
