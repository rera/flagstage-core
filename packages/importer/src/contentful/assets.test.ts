import { describe, expect, it } from "vitest";

import { AssetPlan, isContentfulHost, isSecured } from "./assets";
import { ContentGraph } from "./graph";
import { buildSpace, LOCALES } from "./fixtures";

describe("asset hosts", () => {
  it("only downloads from Contentful's hosts unless an operator points at a mock", () => {
    expect(isContentfulHost("https://images.ctfassets.net/x/y/z.jpg", {})).toBe(true);
    expect(isContentfulHost("https://assets.ctfassets.net/x/y/z.pdf", {})).toBe(true);
    expect(isContentfulHost("https://evilctfassets.net/x.jpg", {})).toBe(false);
    expect(isContentfulHost("http://169.254.169.254/latest/meta-data", {})).toBe(false);
    expect(
      isContentfulHost("http://127.0.0.1:4002/x", {
        FLAGSTAGE_CONTENTFUL_API_BASE: "http://127.0.0.1:4002"
      })
    ).toBe(true);
    expect(isSecured("https://assets.secure.ctfassets.net/x/y/z.png")).toBe(true);
    expect(isSecured("https://images.ctfassets.net/x/y/z.png")).toBe(false);
  });

  it("does not use a file the API places on another host", () => {
    const space = buildSpace({ stories: 1, assetBase: "http://10.0.0.5/internal" });
    const graph = new ContentGraph(LOCALES, undefined);
    for (const asset of space.assets) graph.addAsset(asset);
    const plan = new AssetPlan(graph, "rehost");
    expect(plan.url("asset001")).toBeUndefined();
    expect(plan.notes[0]?.reason).toMatch(/not hosted by Contentful/);
    expect(plan.count).toBe(0);
  });
});
