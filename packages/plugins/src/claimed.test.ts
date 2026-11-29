import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { pluginClaimedPaths } from "./claimed";
import { registerPlugin, unregisterPlugin } from "./registry";
import "./index";

const config = (plugins: Record<string, unknown>) => JSON.stringify({ version: 1, plugins });

afterEach(() => unregisterPlugin("broken-claims"));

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
    expect(
      pluginClaimedPaths(
        config({
          pagination: {
            enabled: true,
            settings: {
              mode: "load-more",
              groups: [{ id: "news", base: "/news" }]
            }
          }
        }),
        () => null
      )
    ).toEqual(["news/index.html", "news/page/{n}/index.html", "news/page/{n}/fragment.html"]);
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

  it("keeps healthy claims when one site-private claimedPaths hook fails", () => {
    registerPlugin({
      id: "broken-claims",
      label: "Broken claims",
      settings: z.object({}),
      hooks: {
        claimedPaths: () => {
          throw new Error("broken");
        }
      }
    });

    expect(
      pluginClaimedPaths(
        config({
          "broken-claims": { enabled: true },
          pagination: { enabled: true }
        }),
        () => null
      )
    ).toContain("news/index.html");
  });
});
