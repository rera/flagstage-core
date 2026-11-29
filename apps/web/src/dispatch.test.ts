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

const { startImport } = await import("./dispatch");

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
