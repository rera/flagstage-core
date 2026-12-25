import { expect, vi, it } from "vitest";
const worker = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  end: vi.fn(),
  publish: vi.fn(),
  tick: vi.fn(),
  maintenance: vi.fn()
}));
vi.mock("@flagstage/config", () => ({ loadConfig: () => ({}) }));
vi.mock("@flagstage/db", () => ({
  createDb: () => ({ pool: { connect: async () => worker, end: worker.end } })
}));
vi.mock("@flagstage/publish", () => ({ ensurePlugins: vi.fn(), failStalePublishRuns: vi.fn() }));
vi.mock("./database", () => ({ database: vi.fn() }));
vi.mock("./boot", () => ({ tickSchedules: worker.tick, maintenance: worker.maintenance }));
vi.mock("./publish-job", () => ({ runPublishJob: worker.publish }));
vi.mock("./import-task", () => ({ reconcileImports: vi.fn() }));
import { publishHandler } from "./publish-handler";
it("routes publish events separately and releases maintenance locks on failure", async () => {
  await publishHandler({ publishRunId: "run" });
  expect(worker.publish).toHaveBeenCalledWith("run");
  expect(worker.query).not.toHaveBeenCalled();
  worker.query
    .mockResolvedValueOnce({ rows: [{ acquired: false }] })
    .mockResolvedValueOnce({ rows: [{ acquired: true }] });
  await publishHandler({ maintenance: true });
  expect(worker.tick).not.toHaveBeenCalled();
  worker.maintenance.mockRejectedValueOnce(Error("failed"));
  await expect(publishHandler({ maintenance: true })).rejects.toThrow("failed");
  expect(worker.tick).toHaveBeenCalledOnce();
  expect(worker.release).toHaveBeenCalledWith(true);
  expect(worker.end).toHaveBeenCalledTimes(2);
});
