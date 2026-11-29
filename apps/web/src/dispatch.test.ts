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

const { importTaskEnvironment, startImport } = await import("./dispatch");

const job = { siteId: "site", runId: "run", sourceUrl: "https://www.example.com/" };

describe("startImport on ECS", () => {
  beforeEach(() => {
    vi.stubEnv("ECS_CLUSTER", "cluster");
    vi.stubEnv("IMPORT_TASK_DEFINITION", "import:1");
    ecs.sent = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the import task", async () => {
    ecs.reply = { tasks: [{ taskArn: "arn:task" }], failures: [] };
    await expect(startImport(job)).resolves.toBeUndefined();
    expect(ecs.sent).toHaveLength(1);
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
