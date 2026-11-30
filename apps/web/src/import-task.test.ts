import { describe, expect, it } from "vitest";

import { importTaskState } from "./import-task";

describe("importTaskState", () => {
  it("reports a task that is still going as running", () => {
    expect(importTaskState({ tasks: [{ lastStatus: "RUNNING" }], $metadata: {} })).toEqual({
      state: "running"
    });
    expect(importTaskState({ tasks: [{ lastStatus: "PROVISIONING" }], $metadata: {} })).toEqual({
      state: "running"
    });
  });

  it("reports a stopped task with its stop reason and the container's exit", () => {
    expect(
      importTaskState({
        tasks: [
          {
            lastStatus: "STOPPED",
            stoppedReason: "Essential container in task exited",
            containers: [
              { name: "other", reason: "ignored" },
              { name: "import", reason: "OutOfMemoryError: Container killed", exitCode: 137 }
            ]
          }
        ],
        $metadata: {}
      })
    ).toEqual({
      state: "stopped",
      reason:
        "Essential container in task exited; OutOfMemoryError: Container killed; exit code 137"
    });
  });

  it("falls back to the stop code, and reports a task ECS no longer knows as missing", () => {
    expect(
      importTaskState({
        tasks: [{ lastStatus: "STOPPED", stopCode: "TaskFailedToStart" }],
        $metadata: {}
      })
    ).toEqual({ state: "stopped", reason: "TaskFailedToStart" });
    expect(
      importTaskState({ tasks: [], failures: [{ reason: "MISSING" }], $metadata: {} })
    ).toEqual({
      state: "missing"
    });
  });

  it("throws on any other failure, so the run is left for the next check", () => {
    expect(() =>
      importTaskState({ tasks: [], failures: [{ reason: "ACCESS_DENIED" }], $metadata: {} })
    ).toThrow(/ACCESS_DENIED/);
  });
});
