import { describe, expect, it } from "vitest";

import {
  DEFAULT_IMPORT_HOST_INTERVAL_MS,
  defaultImporterSettings,
  effectiveHostIntervalMs,
  LEGACY_TASK_SIZES,
  importerSettingsPatchSchema,
  importerSettingsSchema,
  isLegacyTaskSize
} from "./importer-settings";

const valid = (patch: Record<string, unknown>) =>
  importerSettingsSchema.safeParse({ ...defaultImporterSettings(), ...patch }).success;

describe("import task size", () => {
  it("defaults to the deployment's own size, so nothing changes until an admin sets it", () => {
    expect(defaultImporterSettings()).toMatchObject({
      importTaskCpu: null,
      importTaskMemory: null,
      importRenderConcurrency: null,
      importRenderIdleMs: null
    });
  });

  it("accepts the legacy worker pairs up to 8 vCPU and 16 GB, and beyond", () => {
    expect(isLegacyTaskSize(2048, 4096)).toBe(true);
    expect(isLegacyTaskSize(4096, 30720)).toBe(true);
    expect(isLegacyTaskSize(8192, 16384)).toBe(true);
    expect(isLegacyTaskSize(8192, 61440)).toBe(true);
    expect(isLegacyTaskSize(16384, 122880)).toBe(true);
    expect(valid({ importTaskCpu: 8192, importTaskMemory: 16384 })).toBe(true);
  });

  it("refuses pairs legacy workers rejected", () => {
    expect(isLegacyTaskSize(1024, 16384)).toBe(false);
    expect(isLegacyTaskSize(8192, 8192)).toBe(false);
    expect(isLegacyTaskSize(8192, 18432)).toBe(false);
    expect(isLegacyTaskSize(300, 1024)).toBe(false);
    expect(valid({ importTaskCpu: 2048, importTaskMemory: 1024 })).toBe(false);
  });

  it("requires CPU and memory together", () => {
    expect(valid({ importTaskCpu: 4096 })).toBe(false);
    expect(valid({ importTaskMemory: 8192 })).toBe(false);
  });

  it("lists memory in ascending order for every CPU size", () => {
    for (const size of LEGACY_TASK_SIZES) {
      expect([...size.memory].sort((a, b) => a - b)).toEqual(size.memory);
    }
  });
});

describe("host interval", () => {
  it("is unset by default, which means 200 ms in code", () => {
    expect(DEFAULT_IMPORT_HOST_INTERVAL_MS).toBe(200);
    expect(defaultImporterSettings().hostIntervalMs).toBeNull();
    expect(effectiveHostIntervalMs(defaultImporterSettings())).toBe(200);
    expect(effectiveHostIntervalMs({ hostIntervalMs: 0 })).toBe(0);
    expect(effectiveHostIntervalMs({ hostIntervalMs: 1500 })).toBe(1500);
  });

  it("takes a whole number of milliseconds from 0 to 60000", () => {
    for (const value of [null, 0, 1, 200, 60_000])
      expect(valid({ hostIntervalMs: value })).toBe(true);
    for (const value of [-1, 60_001, 1.5, Number.NaN, "200"]) {
      expect(valid({ hostIntervalMs: value })).toBe(false);
    }
  });

  it("is a field a patch can set on its own, or clear with null", () => {
    expect(importerSettingsPatchSchema.safeParse({ hostIntervalMs: 0 }).success).toBe(true);
    expect(importerSettingsPatchSchema.safeParse({ hostIntervalMs: null }).success).toBe(true);
    expect(importerSettingsPatchSchema.safeParse({ hostIntervalMs: 60_001 }).success).toBe(false);
  });
});

describe("render settings", () => {
  it("bounds the concurrency and the idle wait", () => {
    expect(valid({ importRenderConcurrency: 1, importRenderIdleMs: 1000 })).toBe(true);
    expect(valid({ importRenderConcurrency: 16, importRenderIdleMs: 60_000 })).toBe(true);
    expect(valid({ importRenderConcurrency: 0 })).toBe(false);
    expect(valid({ importRenderConcurrency: 17 })).toBe(false);
    expect(valid({ importRenderConcurrency: 2.5 })).toBe(false);
    expect(valid({ importRenderIdleMs: 999 })).toBe(false);
    expect(valid({ importRenderIdleMs: 60_001 })).toBe(false);
  });

  it("lets a patch clear a setting with null", () => {
    expect(importerSettingsPatchSchema.safeParse({ importRenderConcurrency: null }).success).toBe(
      true
    );
  });
});
