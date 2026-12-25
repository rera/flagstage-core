import { afterEach, expect, it, vi } from "vitest";

const worker = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  sync: vi.fn(),
  failure: vi.fn(),
  recent: vi.fn()
}));

vi.mock("@flagstage/config", () => ({
  createLogger: () => ({}),
  loadConfig: () => ({}),
  emitFailure: worker.failure
}));
vi.mock("@flagstage/db", () => ({ getDb: () => ({}) }));
vi.mock("@flagstage/auth", () => ({}));
vi.mock("@flagstage/core", () => ({}));
vi.mock("@flagstage/analytics", () => ({}));
vi.mock("@flagstage/domains", () => ({}));
vi.mock("@flagstage/storage", () => ({ createBlobStore: () => worker }));
vi.mock("@flagstage/publish", () => ({
  redirectEdge: () => ({}),
  runDueSchedules: async () => [],
  recentPublishedSchedules: worker.recent,
  syncScheduleHost: worker.sync,
  RedirectMapError: class extends Error {}
}));

afterEach(() => vi.unstubAllEnvs());

it("retries a missed edge write and remembers completed schedules across tasks", async () => {
  vi.stubEnv("MAINTENANCE_TASK", "1");
  worker.recent.mockResolvedValue([{ id: "schedule", updatedAt: new Date(10) }]);
  worker.sync.mockRejectedValueOnce(new Error("unavailable"));
  const { tickSchedules } = await import("./boot");
  await tickSchedules();
  expect(worker.failure).toHaveBeenCalledOnce();
  expect(worker.put).not.toHaveBeenCalled();
  await tickSchedules();
  expect(worker.put).toHaveBeenCalledWith(
    "maintenance/schedules/schedule",
    Buffer.from("schedule:10")
  );

  vi.resetModules();
  worker.get.mockResolvedValue({ body: Buffer.from("schedule:10") });
  const next = await import("./boot");
  await next.tickSchedules();
  expect(worker.sync).toHaveBeenCalledTimes(2);
  worker.recent.mockResolvedValue([{ id: "schedule", updatedAt: new Date(20) }]);
  await next.tickSchedules();
  expect(worker.sync).toHaveBeenCalledTimes(3);
});
