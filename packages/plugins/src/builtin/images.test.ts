import { describe, expect, it } from "vitest";

import { ASSET_MAP_PATH, parseAssetMap, serializeAssetMap, type AssetMap } from "../assets";
import { PluginBuild } from "../build";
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

function build(settings: Record<string, unknown>, html: string, map: AssetMap | null = MAP) {
  const pb = PluginBuild.create({
    configText: JSON.stringify({ version: 1, plugins: { images: { enabled: true, settings } } }),
    readFile: (path) => (path === ASSET_MAP_PATH && map ? serializeAssetMap(map) : null)
  });
  return pb?.page("news/story.html", html) ?? "";
}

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

describe("transform", () => {
  it("adds width, height, and lazy loading, and keeps alt text and the caption", () => {
    const out = build(
      { eager: 0 },
      page(
        '<figure><img src="/assets/a.jpg" alt="A \\"quoted\\" photo"><figcaption>Photo box</figcaption></figure>'
      )
    );
    expect(out).toContain(
      '<img src="/assets/a.jpg" alt="A \\"quoted\\" photo" width="1200" height="800" loading="lazy" decoding="async">'
    );
    expect(out).toContain("<figcaption>Photo box</figcaption>");
  });

  it("leaves the first images eager and lazy-loads the rest, and respects what the page says", () => {
    const out = build(
      {},
      page(
        '<img src="/assets/a.jpg" alt=""><img src="/assets/a.jpg" alt=""><img src="/assets/a.jpg" alt="" loading="eager" width="300">'
      )
    );
    const tags = out.match(/<img[^>]*>/g) ?? [];
    expect(tags[0]).not.toContain("loading");
    expect(tags[1]).toContain('loading="lazy"');
    expect(tags[2]).toContain('loading="eager"');
    expect(tags[2]).toContain('width="300" height="200"');
  });

  it("builds a srcset from a provider's width parameter without going over the image's own width", () => {
    const settings = { providers: [{ host: "images.example.net", param: "w" }], eager: 5 };
    const out = build(
      settings,
      page('<img src="https://images.example.net/x/y.jpg?fit=crop" alt="Y">')
    );
    expect(out).toContain(
      'srcset="https://images.example.net/x/y.jpg?fit=crop&amp;w=480 480w, https://images.example.net/x/y.jpg?fit=crop&amp;w=960 960w, https://images.example.net/x/y.jpg?fit=crop&amp;w=1440 1440w"'
    );
    expect(out).toContain('sizes="(min-width: 960px) 960px, 100vw"');
    const small = build(
      { ...settings, widths: [480, 960, 1440, 2400] },
      page('<img src="https://images.example.net/x/y.jpg" alt="Y">')
    );
    expect(small).toContain("2400w");
    expect(small).not.toContain("loading");
  });

  it("builds a srcset for a stored image from a resizer, and skips images it cannot resize", () => {
    const settings = { resizer: "https://img.example.com/{width}{src}", eager: 5 };
    const out = build(
      settings,
      page(
        '<img src="/assets/a.jpg" alt=""><img src="/assets/logo.svg" alt=""><img src="/other.gif" alt="">'
      )
    );
    const [jpg, svg, gif] = out.match(/<img[^>]*>/g) ?? [];
    expect(jpg).toContain(
      'srcset="https://img.example.com/480/assets/a.jpg 480w, https://img.example.com/960/assets/a.jpg 960w, /assets/a.jpg 1200w"'
    );
    expect(jpg).not.toContain("1440w");
    expect(svg).not.toContain("srcset");
    expect(gif).not.toContain("srcset");
  });

  it("resolves a relative src against the page, and finds a file by its old address", () => {
    const out = build(
      { eager: 5 },
      page('<img src="../assets/a.jpg" alt=""><img src="https://old.example/a.jpg" alt="">')
    );
    expect(out.match(/width="1200" height="800"/g)).toHaveLength(2);
  });

  it("does not touch an existing srcset, a picture with sources, or images in scripts and comments", () => {
    const existing =
      '<img src="/assets/a.jpg" srcset="/a-1.jpg 1x, /a-2.jpg 2x" alt="" loading="lazy" width="1" height="1">';
    const picture =
      '<picture><source srcset="/a.webp" type="image/webp"><img src="/assets/a.jpg" alt="" loading="lazy"></picture>';
    const hidden =
      '<script>var t = \'<img src="/assets/a.jpg">\';</script><!-- <img src="/assets/a.jpg"> -->';
    const settings = { resizer: "/r/{width}{src}", eager: 0 };
    const out = build(settings, page(existing + picture + hidden));
    expect(out).toContain(existing);
    expect(out).toContain(
      '<img src="/assets/a.jpg" alt="" loading="lazy" width="1200" height="800">'
    );
    expect(out).toContain(hidden);
    expect(out.match(/srcset=/g)).toHaveLength(2);
  });

  it("does not generate a srcset for an image in a picture with uppercase source markup", () => {
    const picture =
      '<PICTURE><SOURCE srcset="/a.webp" type="image/webp"><IMG src="/assets/a.jpg" alt="A"></PICTURE>';
    const out = build({ resizer: "/r/{width}{src}", eager: 5 }, page(picture));
    const image = out.match(/<IMG[^>]*>/)?.[0] ?? "";

    expect(image).not.toContain("srcset");
    expect(image).toContain('alt="A"');
  });

  it("is a no-op for a page with no images, a data URI, and when the map is missing", () => {
    expect(build({}, page("<p>none</p>"))).toBe(page("<p>none</p>"));
    const data = page('<img src="data:image/gif;base64,R0lGOD" alt="">');
    expect(build({ eager: 0 }, data)).toBe(data);
    expect(build({ eager: 0 }, page('<img src="/assets/a.jpg" alt="">'), null)).toContain(
      'loading="lazy"'
    );
  });
});

describe("settings", () => {
  it("rejects a resizer without the placeholders, and draws a form", () => {
    const plugin = getPlugin("images");
    expect(plugin?.settings.safeParse({ resizer: "https://x.test/img" }).success).toBe(false);
    expect(plugin?.settings.safeParse({ resizer: "/r/{width}{src}" }).success).toBe(true);
    expect(describeSettings(plugin!.settings).map((field) => field.name)).toEqual([
      "rehostHosts",
      "providers",
      "resizer",
      "widths",
      "sizes",
      "eager"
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
