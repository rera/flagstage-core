import { describe, expect, it } from "vitest";

import { pluginClaimedPaths } from "./claimed";
import "./index";

const config = (plugins: Record<string, unknown>) => JSON.stringify({ version: 1, plugins });

describe("pluginClaimedPaths", () => {
  it("lists the paths Pagination may write over, from its groups", () => {
    expect(pluginClaimedPaths(config({ pagination: { enabled: true } }), () => null)).toEqual([
      "news/index.html",
      "news/page/{n}/index.html",
      "sections/{section}/index.html",
      "sections/{section}/page/{n}/index.html",
      "tags/{tag}/index.html",
      "tags/{tag}/page/{n}/index.html"
    ]);
    expect(
      pluginClaimedPaths(
        config({
          pagination: {
            enabled: true,
            settings: {
              groups: [
                { id: "root", base: "/" },
                { id: "tags", match: "tag", base: "/tags/{tag}" }
              ]
            }
          }
        }),
        () => null
      )
    ).toEqual([
      "index.html",
      "page/{n}/index.html",
      "tags/{tag}/index.html",
      "tags/{tag}/page/{n}/index.html"
    ]);
  });

  it("is empty when the plugin is off, the config is bad, or the older listing engine owns the paths", () => {
    expect(pluginClaimedPaths(null, () => null)).toEqual([]);
    expect(pluginClaimedPaths(config({ pagination: { enabled: false } }), () => null)).toEqual([]);
    expect(pluginClaimedPaths("{", () => null)).toEqual([]);
    expect(
      pluginClaimedPaths(
        config({ pagination: { enabled: true, settings: { pageSize: 0 } } }),
        () => null
      )
    ).toEqual([]);
    expect(
      pluginClaimedPaths(config({ pagination: { enabled: true } }), (path) =>
        path === ".flagstage/listings.json" ? "{}" : null
      )
    ).toEqual([]);
  });
});
