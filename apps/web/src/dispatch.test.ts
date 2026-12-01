import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ecs = vi.hoisted(() => ({ reply: {} as unknown, sent: [] as unknown[] }));

vi.mock("@aws-sdk/client-ecs", () => ({
  ECSClient: class {
    async send(command: unknown) {
      ecs.sent.push(command);
      return ecs.reply;
    }
  },
  RunTaskCommand: class {
    constructor(readonly input: unknown) {}
  }
}));

const settings = vi.hoisted(() => ({
  value: {
    importTaskCpu: null,
    importTaskMemory: null,
    importRenderConcurrency: null,
    importRenderIdleMs: null
  } as Record<string, number | null>,
  updates: [] as unknown[]
}));

vi.mock("@flagstage/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/core")>()),
  getImporterSettings: async () => settings.value
}));
vi.mock("@flagstage/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/config")>()),
  loadConfig: () => ({ DATABASE_URL: "postgres://unused" })
}));
vi.mock("@flagstage/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/db")>()),
  getDb: () => ({
    update: () => ({
      set: (values: unknown) => ({
        where: async () => {
          settings.updates.push(values);
        }
      })
    })
  })
}));

const { importTaskEnvironment, importTaskOverrides, startImport } = await import("./dispatch");

const job = { siteId: "site", runId: "run", sourceUrl: "https://www.example.com/" };

describe("startImport on ECS", () => {
  beforeEach(() => {
    vi.stubEnv("ECS_CLUSTER", "cluster");
    vi.stubEnv("IMPORT_TASK_DEFINITION", "import:1");
    ecs.sent = [];
    settings.updates = [];
    settings.value = {
      importTaskCpu: null,
      importTaskMemory: null,
      importRenderConcurrency: null,
      importRenderIdleMs: null
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the import task", async () => {
    ecs.reply = { tasks: [{ taskArn: "arn:task" }], failures: [] };
    await expect(startImport(job)).resolves.toBeUndefined();
    expect(ecs.sent).toHaveLength(1);
    expect(settings.updates).toEqual([{ taskArn: "arn:task" }]);
  });

  it("runs at the task definition's size when no settings are stored", async () => {
    ecs.reply = { tasks: [{ taskArn: "arn:task" }], failures: [] };
    await startImport(job);
    const input = (ecs.sent[0] as { input: { overrides: Record<string, unknown> } }).input;
    expect(input.overrides).not.toHaveProperty("cpu");
    expect(input.overrides).not.toHaveProperty("memory");
    expect(JSON.stringify(input.overrides)).not.toContain("IMPORT_RENDER");
  });

  it("passes the stored size and render settings as RunTask overrides", async () => {
    ecs.reply = { tasks: [{ taskArn: "arn:task" }], failures: [] };
    settings.value = {
      importTaskCpu: 8192,
      importTaskMemory: 16384,
      importRenderConcurrency: 12,
      importRenderIdleMs: 30_000
    };
    await startImport(job);
    const input = (ecs.sent[0] as { input: { overrides: unknown } }).input;
    expect(input.overrides).toEqual({
      cpu: "8192",
      memory: "16384",
      containerOverrides: [
        {
          name: "import",
          environment: [
            { name: "IMPORT_SITE_ID", value: "site" },
            { name: "IMPORT_RUN_ID", value: "run" },
            { name: "SOURCE_URL", value: "https://www.example.com/" },
            { name: "IMPORT_RENDER_CONCURRENCY", value: "12" },
            { name: "IMPORT_RENDER_TIMEOUT_MS", value: "30000" }
          ]
        }
      ]
    });
  });

  it("leaves the pause between requests to the task, which reads it from the settings row", async () => {
    ecs.reply = { tasks: [{ taskArn: "arn:task" }], failures: [] };
    settings.value = { ...settings.value, hostIntervalMs: 1500 };
    await startImport(job);
    const input = (ecs.sent[0] as { input: { overrides: unknown } }).input;
    expect(JSON.stringify(input.overrides)).not.toMatch(/HOST_INTERVAL|1500/);
  });

  it("fails when ECS answers without starting a task", async () => {
    ecs.reply = { tasks: [], failures: [{ reason: "RESOURCE:MEMORY" }] };
    await expect(startImport(job)).rejects.toThrow(/RESOURCE:MEMORY/);
    ecs.reply = { tasks: [], failures: [] };
    await expect(startImport(job)).rejects.toThrow(/did not start/);
  });
});

describe("importTaskEnvironment", () => {
  it("passes the selected importer to the deployed worker", () => {
    expect(
      importTaskEnvironment({
        siteId: "site-1",
        runId: "run-1",
        sourceUrl: "https://example.com",
        source: "wordpress"
      })
    ).toEqual([
      { name: "IMPORT_SITE_ID", value: "site-1" },
      { name: "IMPORT_RUN_ID", value: "run-1" },
      { name: "SOURCE_URL", value: "https://example.com" },
      { name: "IMPORT_SOURCE", value: "wordpress" }
    ]);
  });
});

describe("importTaskOverrides", () => {
  type TaskSettings = NonNullable<Parameters<typeof importTaskOverrides>[1]>;
  const none: TaskSettings = {
    importTaskCpu: null,
    importTaskMemory: null,
    importRenderConcurrency: null,
    importRenderIdleMs: null
  };

  it("sets the task size only when both halves are stored", () => {
    expect(importTaskOverrides(job, none)).not.toHaveProperty("cpu");
    expect(importTaskOverrides(job, { ...none, importTaskCpu: 4096 })).not.toHaveProperty("cpu");
    expect(
      importTaskOverrides(job, { ...none, importTaskCpu: 4096, importTaskMemory: 8192 })
    ).toMatchObject({ cpu: "4096", memory: "8192" });
  });

  it("overrides each render setting on its own", () => {
    const only = (patch: Partial<TaskSettings>) =>
      importTaskEnvironment(job, { ...none, ...patch }).map((item) => item.name);
    expect(only({ importRenderConcurrency: 2 })).toContain("IMPORT_RENDER_CONCURRENCY");
    expect(only({ importRenderConcurrency: 2 })).not.toContain("IMPORT_RENDER_TIMEOUT_MS");
    expect(only({ importRenderIdleMs: 5000 })).toContain("IMPORT_RENDER_TIMEOUT_MS");
    expect(only({ importRenderIdleMs: 5000 })).not.toContain("IMPORT_RENDER_CONCURRENCY");
  });
});
