import { describe, expect, it } from "vitest";

import {
  MAX_REPORT_TEXT_LENGTH,
  MAX_REQUEST_PATHS,
  MAX_UNRENDERED_LISTED,
  addRendering,
  emptyRenderTally,
  readRenderTally,
  renderReport
} from "./render-report";

describe("render report size", () => {
  it("counts every page and lists a bounded number of paths", () => {
    const tally = emptyRenderTally();
    const pages = MAX_UNRENDERED_LISTED + MAX_REQUEST_PATHS + 100;
    for (let index = 0; index < pages; index += 1) {
      addRendering(tally, `/page/${index}`, { rendered: false, reason: "x".repeat(5000) });
      addRendering(tally, `/ok/${index}`, {
        rendered: true,
        requests: [
          { method: "GET", path: `/api/${index}`, via: "fetch" },
          { method: "GET", path: "/api/shared", via: "fetch" }
        ]
      });
    }
    const report = renderReport(tally);
    expect(report?.rendered).toBe(pages);
    expect(report?.unrendered).toBe(pages);
    expect(report?.unrenderedPages).toHaveLength(MAX_UNRENDERED_LISTED);
    expect(report?.unrenderedPages[0]?.reason).toHaveLength(MAX_REPORT_TEXT_LENGTH);
    expect(report?.runtimeRequests).toHaveLength(MAX_REQUEST_PATHS);
    expect(report?.pagesWithRuntimeRequests).toBe(pages);
    expect(JSON.stringify(report).length).toBeLessThan(500_000);
  });

  it("lists a request once with how many pages made it, and a few of them", () => {
    const tally = emptyRenderTally();
    for (const page of ["/a", "/b", "/c", "/d", "/e"]) {
      addRendering(tally, page, {
        rendered: true,
        requests: [{ method: "GET", path: "/api/items", via: "fetch" }]
      });
    }
    expect(renderReport(tally)?.runtimeRequests).toEqual([
      {
        method: "GET",
        path: "/api/items",
        via: "fetch",
        pages: 5,
        samplePages: ["/a", "/b", "/c"]
      }
    ]);
  });

  it("counts a page whose requests did not all fit, once, in the omitted count", () => {
    const tally = emptyRenderTally();
    addRendering(tally, "/a", { rendered: true, requests: [], requestsOmitted: 4 });
    addRendering(tally, "/b", { rendered: true, requests: [] });
    const report = renderReport(tally);
    expect(report?.pagesWithRuntimeRequests).toBe(1);
    expect(report?.runtimeRequestsOmitted).toBe(1);
  });

  it("has nothing to report when no page was read by a browser", () => {
    expect(renderReport(emptyRenderTally())).toBeUndefined();
  });

  it("reads back what it wrote, and drops what is not the right shape", () => {
    const tally = emptyRenderTally();
    addRendering(tally, "/a", {
      rendered: true,
      requests: [{ method: "GET", path: "/api/items", via: "fetch" }]
    });
    addRendering(tally, "/b", { rendered: false, reason: "Render failed." });
    expect(readRenderTally(JSON.parse(JSON.stringify(tally)))).toEqual(tally);
    expect(readRenderTally("nope")).toEqual(emptyRenderTally());
    const damaged = readRenderTally({
      rendered: -1,
      unrenderedPages: [{ path: 1 }, { path: "/ok", reason: "r" }],
      runtimeRequests: [{ method: "GET", path: "/x", via: "bogus", samplePages: [] }]
    });
    expect(damaged.rendered).toBe(0);
    expect(damaged.unrenderedPages).toEqual([{ path: "/ok", reason: "r" }]);
    expect(damaged.runtimeRequests).toEqual([]);
  });
});
