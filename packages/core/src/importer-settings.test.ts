import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { DEFAULT_DECISION_MODEL_ID, effectiveHostIntervalMs } from "@flagstage/config";
import type { Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";

import {
  getImporterSettings,
  ImporterSettingsError,
  updateImporterSettings
} from "./importer-settings";
import type { Principal } from "./policy";

const admin: Principal = { id: "admin-1", orgRole: "admin", memberships: [] };
const accountAdmin: Principal = {
  id: "acct-1",
  orgRole: "none",
  memberships: [{ accountId: "acct", role: "account_admin" }]
};

async function database() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0005_importer_settings.sql",
    "0008_import_caps.sql",
    "0013_import_task_sizing.sql",
    "0018_import_host_interval.sql"
  ]) {
    const sqlText = readFileSync(join(root, file), "utf8");
    for (const statement of sqlText.split("--> statement-breakpoint")) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  return { db, client };
}

const defaults = {
  decisionModel: { provider: "bedrock" as const, modelId: DEFAULT_DECISION_MODEL_ID },
  decisionEnabled: true,
  decisionConfidenceThreshold: 0.6,
  maxPages: 5000,
  maxAssets: 20000,
  disabledImporters: [] as string[],
  hostIntervalMs: null,
  importTaskCpu: null,
  importTaskMemory: null,
  importRenderConcurrency: null,
  importRenderIdleMs: null
};

describe("importer settings", () => {
  it("returns the Haiku 4.5 defaults when the row is missing", async () => {
    const { db, client } = await database();
    try {
      const settings = await getImporterSettings(db);
      expect(DEFAULT_DECISION_MODEL_ID).toBe("global.anthropic.claude-haiku-4-5-20251001-v1:0");
      expect(settings).toEqual(defaults);
    } finally {
      await client.close();
    }
  });

  it("updates the row and reads it back", async () => {
    const { db, client } = await database();
    try {
      const saved = await updateImporterSettings(db, admin, {
        decisionModel: { provider: "bedrock", modelId: "anthropic.claude-haiku-4-5-test" },
        decisionEnabled: false,
        decisionConfidenceThreshold: 0.25
      });
      expect(saved.decisionModel.modelId).toBe("anthropic.claude-haiku-4-5-test");
      expect(await getImporterSettings(db)).toEqual(saved);

      const merged = await updateImporterSettings(db, admin, { decisionEnabled: true });
      expect(merged).toEqual({
        decisionModel: { provider: "bedrock", modelId: "anthropic.claude-haiku-4-5-test" },
        decisionEnabled: true,
        decisionConfidenceThreshold: 0.25,
        maxPages: 5000,
        maxAssets: 20000,
        disabledImporters: [],
        hostIntervalMs: null,
        importTaskCpu: null,
        importTaskMemory: null,
        importRenderConcurrency: null,
        importRenderIdleMs: null
      });
      expect(await getImporterSettings(db)).toEqual(merged);
    } finally {
      await client.close();
    }
  });

  it("refuses an account admin and an invalid patch", async () => {
    const { db, client } = await database();
    try {
      await expect(
        updateImporterSettings(db, accountAdmin, { decisionEnabled: false })
      ).rejects.toBeInstanceOf(ImporterSettingsError);
      await expect(
        updateImporterSettings(db, { ...admin, disabled: true }, { decisionEnabled: false })
      ).rejects.toThrow(/platform admin/);

      await expect(
        updateImporterSettings(db, admin, { decisionConfidenceThreshold: 2 })
      ).rejects.toThrow(/decisionConfidenceThreshold/);
      await expect(
        updateImporterSettings(db, admin, {
          decisionModel: { provider: "bedrock", modelId: "  " }
        })
      ).rejects.toThrow(/modelId/);

      expect(await getImporterSettings(db)).toEqual(defaults);
    } finally {
      await client.close();
    }
  });

  it("stores page and asset caps, and which importers are off", async () => {
    const { db, client } = await database();
    try {
      const saved = await updateImporterSettings(db, admin, { maxPages: 12, maxAssets: 34 });
      expect(saved.maxPages).toBe(12);
      expect(saved.maxAssets).toBe(34);
      expect(await getImporterSettings(db)).toEqual(saved);

      const off = await updateImporterSettings(db, admin, { disabledImporters: ["public-site"] });
      expect(off.disabledImporters).toEqual(["public-site"]);
      expect(off.maxPages).toBe(12);
      const on = await updateImporterSettings(db, admin, { disabledImporters: [] });
      expect(on.disabledImporters).toEqual([]);
      expect(await getImporterSettings(db)).toEqual(on);

      await expect(updateImporterSettings(db, admin, { maxPages: 0 })).rejects.toThrow(/maxPages/);
      await expect(updateImporterSettings(db, admin, { maxAssets: 1.5 })).rejects.toThrow(
        /maxAssets/
      );
      expect((await getImporterSettings(db)).maxPages).toBe(12);
    } finally {
      await client.close();
    }
  });

  it("stores the pause between import requests, including 0, and keeps it through other updates", async () => {
    const { db, client } = await database();
    try {
      const slow = await updateImporterSettings(db, admin, { hostIntervalMs: 1500 });
      expect(slow.hostIntervalMs).toBe(1500);
      expect(await getImporterSettings(db)).toEqual(slow);

      const unrelated = await updateImporterSettings(db, admin, { maxPages: 99 });
      expect(unrelated.hostIntervalMs).toBe(1500);

      const off = await updateImporterSettings(db, admin, { hostIntervalMs: 0 });
      expect(off.hostIntervalMs).toBe(0);
      expect((await getImporterSettings(db)).hostIntervalMs).toBe(0);

      const max = await updateImporterSettings(db, admin, { hostIntervalMs: 60_000 });
      expect(max.hostIntervalMs).toBe(60_000);

      const cleared = await updateImporterSettings(db, admin, { hostIntervalMs: null });
      expect(cleared.hostIntervalMs).toBeNull();
      expect(await getImporterSettings(db)).toEqual(cleared);
    } finally {
      await client.close();
    }
  });

  it("stores NULL until an admin types a value, whatever else is saved", async () => {
    const { db, client } = await database();
    try {
      const stored = async () =>
        (
          await client.query<{ host_interval_ms: number | null }>(
            "SELECT host_interval_ms FROM importer_settings WHERE id = 'platform'"
          )
        ).rows[0]?.host_interval_ms;
      await updateImporterSettings(db, admin, { maxPages: 99 });
      expect(await stored()).toBeNull();
      await updateImporterSettings(db, admin, { disabledImporters: ["public-site"] });
      expect(await stored()).toBeNull();
      const blank = await getImporterSettings(db);
      expect(blank.hostIntervalMs).toBeNull();
      expect(effectiveHostIntervalMs(blank)).toBe(200);

      await updateImporterSettings(db, admin, { hostIntervalMs: 0 });
      expect(await stored()).toBe(0);
      await updateImporterSettings(db, admin, { maxAssets: 5 });
      expect(await stored()).toBe(0);
      await updateImporterSettings(db, admin, { hostIntervalMs: null });
      expect(await stored()).toBeNull();
    } finally {
      await client.close();
    }
  });

  it("reads a row saved before the setting existed as 200 ms", async () => {
    const { db, client } = await database();
    try {
      await client.exec(
        `INSERT INTO importer_settings (id, decision_model, decision_enabled, decision_confidence_threshold, max_pages, max_assets) VALUES ('platform', '{"provider":"bedrock","modelId":"m"}'::jsonb, true, 0.6, 10, 20)`
      );
      const legacy = await getImporterSettings(db);
      expect(legacy.hostIntervalMs).toBeNull();
      expect(effectiveHostIntervalMs(legacy)).toBe(200);
    } finally {
      await client.close();
    }
  });

  it("refuses a pause outside 0 to 60000 or not a whole number, and a non-admin", async () => {
    const { db, client } = await database();
    try {
      for (const bad of [-1, 60_001, 1.5, Number.NaN]) {
        await expect(updateImporterSettings(db, admin, { hostIntervalMs: bad })).rejects.toThrow(
          /hostIntervalMs/
        );
      }
      await expect(
        updateImporterSettings(db, accountAdmin, { hostIntervalMs: 0 })
      ).rejects.toBeInstanceOf(ImporterSettingsError);
      expect(await getImporterSettings(db)).toEqual(defaults);
    } finally {
      await client.close();
    }
  });

  it("stores the import task size and render settings, and clears them back to the default", async () => {
    const { db, client } = await database();
    try {
      const saved = await updateImporterSettings(db, admin, {
        importTaskCpu: 8192,
        importTaskMemory: 16384,
        importRenderConcurrency: 12,
        importRenderIdleMs: 30_000
      });
      expect(saved).toMatchObject({
        importTaskCpu: 8192,
        importTaskMemory: 16384,
        importRenderConcurrency: 12,
        importRenderIdleMs: 30_000
      });
      expect(await getImporterSettings(db)).toEqual(saved);

      const unrelated = await updateImporterSettings(db, admin, { maxPages: 99 });
      expect(unrelated.importTaskCpu).toBe(8192);
      expect(unrelated.importRenderConcurrency).toBe(12);

      const cleared = await updateImporterSettings(db, admin, {
        importTaskCpu: null,
        importTaskMemory: null,
        importRenderConcurrency: null,
        importRenderIdleMs: null
      });
      expect(cleared).toMatchObject({
        importTaskCpu: null,
        importTaskMemory: null,
        importRenderConcurrency: null,
        importRenderIdleMs: null
      });
      expect(await getImporterSettings(db)).toEqual(cleared);
    } finally {
      await client.close();
    }
  });

  it("refuses a task size legacy workers did not offer and values out of range", async () => {
    const { db, client } = await database();
    try {
      await expect(
        updateImporterSettings(db, admin, { importTaskCpu: 1024, importTaskMemory: 16384 })
      ).rejects.toThrow(/not a legacy task size/);
      await expect(updateImporterSettings(db, admin, { importTaskCpu: 4096 })).rejects.toThrow(
        /together/
      );
      await expect(
        updateImporterSettings(db, admin, { importRenderConcurrency: 17 })
      ).rejects.toThrow(/importRenderConcurrency/);
      await expect(updateImporterSettings(db, admin, { importRenderIdleMs: 10 })).rejects.toThrow(
        /importRenderIdleMs/
      );
      expect(await getImporterSettings(db)).toEqual(defaults);
    } finally {
      await client.close();
    }
  });

  it("lets only a platform admin change the import task size and render settings", async () => {
    const { db, client } = await database();
    try {
      const patch = {
        importTaskCpu: 8192,
        importTaskMemory: 16384,
        importRenderConcurrency: 12,
        importRenderIdleMs: 30_000
      };
      const others: Principal[] = [
        accountAdmin,
        { id: "member", orgRole: "none", memberships: [{ accountId: "acct", role: "member" }] },
        {
          id: "owner",
          orgRole: "none",
          memberships: [],
          siteGrants: [{ siteId: "site", accountId: "acct", role: "owner" }]
        },
        { id: "nobody", orgRole: "none", memberships: [] },
        { ...admin, disabled: true }
      ];
      for (const actor of others) {
        await expect(updateImporterSettings(db, actor, patch)).rejects.toMatchObject({
          code: "forbidden"
        });
        await expect(updateImporterSettings(db, actor, { importTaskCpu: null })).rejects.toThrow(
          /platform admin/
        );
      }
      expect(await getImporterSettings(db)).toEqual(defaults);

      await updateImporterSettings(db, admin, patch);
      await expect(
        updateImporterSettings(db, accountAdmin, {
          importTaskCpu: null,
          importTaskMemory: null
        })
      ).rejects.toBeInstanceOf(ImporterSettingsError);
      expect(await getImporterSettings(db)).toMatchObject(patch);
    } finally {
      await client.close();
    }
  });
});
