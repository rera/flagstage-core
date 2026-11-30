import { describe, expect, it } from "vitest";

import { PUBLISH_PLAN } from "@flagstage/publish";

import { isPublishStep, publishStepLabel, publishSteps } from "./publish-steps";

describe("publish steps", () => {
  it("names every phase of every kind", () => {
    for (const plan of Object.values(PUBLISH_PLAN)) {
      for (const name of plan) {
        expect(isPublishStep(name)).toBe(true);
        expect(publishStepLabel(name)).not.toMatch(/^publish\.step\./);
        expect(publishStepLabel(name).length).toBeGreaterThan(3);
      }
    }
  });

  it("marks the phases before the running one done and the ones after it waiting", () => {
    const steps = publishSteps({ kind: "go-live", status: "running", step: "review", timings: [] });

    expect(steps.map((item) => [item.id, item.state])).toEqual([
      ["edge-redirects", "done"],
      ["build-output", "done"],
      ["review", "active"],
      ["edge-rules", "wait"],
      ["switch", "wait"],
      ["sync-live", "wait"],
      ["invalidate-cdn", "wait"],
      ["host-map", "wait"]
    ]);
  });

  it("shows a failed run's phase as failed rather than running", () => {
    const steps = publishSteps({ kind: "draft", status: "failed", step: "host-map", timings: [] });

    expect(steps.find((item) => item.id === "host-map")?.state).toBe("failed");
    expect(steps.filter((item) => item.state === "active")).toEqual([]);
  });

  it("has nothing running before the first phase starts", () => {
    const steps = publishSteps({ kind: "restore", status: "queued", step: null, timings: [] });

    expect(steps.every((item) => item.state === "wait")).toBe(true);
  });

  it("has no phases for a kind it does not know", () => {
    expect(publishSteps({ kind: "other", step: null, timings: [] })).toEqual([]);
  });
});
