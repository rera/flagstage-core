import { afterEach, expect, it, vi } from "vitest";
const workers = vi.hoisted(() => ({ chat: vi.fn(), publish: vi.fn() }));
vi.mock("../apps/web/src/publish-handler", () => ({ publishHandler: workers.publish }));
vi.mock("../apps/worker/src/lambda", () => ({ handler: workers.chat }));
import { handler } from "../docker/lambda.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it.each(["publish", "revert"])(
  "routes scheduled %s events through the schedule handler on both targets",
  async (action) => {
    const event = { scheduleId: "schedule", action };
    for (const flag of [undefined, "1"]) {
      vi.stubEnv("MAINTENANCE_TASK", flag);
      await handler(event);
    }
    expect(workers.chat).toHaveBeenCalledTimes(2);
    expect(workers.chat).toHaveBeenCalledWith(event);
    expect(workers.publish).not.toHaveBeenCalled();
  }
);
it("routes manual and recurring maintenance events to the publishing worker", async () => {
  vi.stubEnv("MAINTENANCE_TASK", "1");
  await handler({ publishRunId: "run" });
  await handler({ maintenance: true });
  expect(workers.publish.mock.calls).toEqual([[{ publishRunId: "run" }], [{ maintenance: true }]]);
  expect(workers.chat).not.toHaveBeenCalled();
});
