import { describe, expect, it } from "vitest";

import { parseAssetMap, serializeAssetMap, type AssetMap } from "../assets";
import { discoverPlugins } from "../discover";
import { describeSettings } from "../settings-form";
import { getPlugin } from "../registry";
import "../index";

const page = (body: string) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

const MAP: AssetMap = {
  version: 1,
  urls: { "https://old.example/a.jpg": "/assets/a.jpg" },
  files: {
    "/assets/a.jpg": {
      sha256: "a",
      bytes: 10,
      contentType: "image/jpeg",
      width: 1200,
      height: 800
    },
    "/assets/logo.svg": { sha256: "b", bytes: 10, contentType: "image/svg+xml" }
  }
};

describe("asset map", () => {
  it("round trips in a stable order and ignores anything that is not version 1", () => {
    const text = serializeAssetMap(MAP);
    expect(parseAssetMap(text)).toEqual(MAP);
    expect(serializeAssetMap(parseAssetMap(text))).toBe(text);
    expect(parseAssetMap('{"version":2,"urls":{"a":"b"}}')).toEqual({
      version: 1,
      urls: {},
      files: {}
    });
    expect(parseAssetMap("not json").files).toEqual({});
    expect(parseAssetMap(null).urls).toEqual({});
  });
});

describe("the plugin", () => {
  it("is on for every site, and leaves the work to the core pipeline", () => {
    const plugin = getPlugin("images");
    expect(plugin?.defaultEnabled).toBe(true);
    for (const hook of ["index", "generate", "transform", "edge", "client"] as const) {
      expect(plugin?.hooks[hook], hook).toBeUndefined();
    }
  });
});

describe("settings", () => {
  it("rejects a resizer without the placeholders, and draws a form", () => {
    const plugin = getPlugin("images");
    expect(plugin?.settings.safeParse({ resizer: "https://x.test/img" }).success).toBe(false);
    expect(plugin?.settings.safeParse({ resizer: "/r/{width}{src}" }).success).toBe(true);
    expect(describeSettings(plugin!.settings).map((field) => field.name)).toEqual([
      "rehostHosts",
      "skipHosts",
      "providers",
      "resizer",
      "widths",
      "sizes",
      "eager",
      "quality",
      "formats"
    ]);
  });
});

describe("discovery", () => {
  const found = (html: string, importer = "public", url = "https://www.example.com/news/") =>
    discoverPlugins({
      importer,
      only: ["images"],
      pages: [{ path: "news/index.html", url, html: page(html) }]
    });

  it("learns a provider from a srcset that differs only in a width parameter", () => {
    const result = found(
      '<img src="https://cdn.example.net/a.jpg?w=960" srcset="https://cdn.example.net/a.jpg?w=480 480w, https://cdn.example.net/a.jpg?w=960 960w" alt="">'
    );
    expect(result.config.plugins.images).toMatchObject({
      enabled: true,
      settings: { providers: [{ host: "cdn.example.net", param: "w" }] }
    });
    expect(result.report.accepted[0]).toMatchObject({ plugin: "images", label: "images" });
  });

  it("does not learn a provider when srcset candidates change more than the width", () => {
    const result = found(
      '<img src="https://cdn.example.net/a.jpg" srcset="https://cdn.example.net/a.jpg?w=480&fit=cover 480w, https://cdn.example.net/a.jpg?w=960&fit=contain 960w" alt="">'
    );

    expect(result.config.plugins.images?.enabled).toBe(true);
    expect(result.config.plugins.images?.settings).toEqual({});
  });

  it("turns the plugin on for any page with images, and says which other hosts it left alone", () => {
    const result = found(
      '<img src="/a.jpg" alt=""><img src="https://cdn.example.net/b.jpg" alt="">'
    );
    expect(result.config.plugins.images?.enabled).toBe(true);
    expect(JSON.stringify(result.report)).toContain("cdn.example.net");
    expect(result.config.plugins.images?.settings).toEqual({});
  });

  it("does not claim a page with no images or an image in a script", () => {
    expect(found("<p>none</p>").claims).toEqual([]);
    expect(found("<script>'<img src=\"/a.jpg\">'</script>").claims).toEqual([]);
  });

  it("finds the same thing on a WordPress page, a Contentful entry, and a crawl", () => {
    const html = '<img src="/wp-content/a.jpg" alt="A">';
    for (const importer of ["public", "wordpress", "contentful"]) {
      expect(found(html, importer).config.plugins.images?.enabled).toBe(true);
    }
  });
});
