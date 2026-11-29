import { beforeEach, describe, expect, it, vi } from "vitest";

const { ensurePlugins, postMessage } = vi.hoisted(() => ({
  ensurePlugins: vi.fn(async () => []),
  postMessage: vi.fn(async () => ({ continue: false }))
}));

vi.mock("@flagstage/publish", () => ({ ensurePlugins }));
vi.mock("@flagstage/agent", () => ({
  buildAgentEnv: (value: unknown) => value,
  postMessage,
  skillsDirectory: "/skills",
  subprocessRunner: () => ({})
}));
vi.mock("@flagstage/config", () => ({
  emitFailure: vi.fn(),
  failureLogger: () => ({}),
  loadConfig: () => ({
    DATABASE_URL: "postgres://unused",
    APP_URL: "https://app.example.com",
    AGENT_MODEL: "model",
    AI_MODEL_SMALL: "small"
  })
}));
vi.mock("@flagstage/db", () => ({ getDb: () => ({}) }));
vi.mock("@flagstage/storage", () => ({ createBlobStore: () => ({}) }));

import { handler } from "./lambda";

describe("worker Lambda plugin initialization", () => {
  beforeEach(() => {
    ensurePlugins.mockClear();
    postMessage.mockClear();
  });

  it("loads configured plugins before starting an editor turn", async () => {
    await handler({ siteId: "site-1", userId: "user-1", body: "Edit it" });

    expect(ensurePlugins).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledOnce();
    expect(ensurePlugins.mock.invocationCallOrder[0]).toBeLessThan(
      postMessage.mock.invocationCallOrder[0] ?? 0
    );
  });
});
