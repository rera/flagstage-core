import { describe, expect, it } from "vitest";

import { addBaseline, addInventoryBaseline, inventoryOriginals, originalPages } from "./baseline";
import type { CapturedFile, ImportResult } from "./types";

const encoder = new TextEncoder();

const page = (path: string, html: string): CapturedFile => ({
  path,
  body: encoder.encode(html),
  contentType: "text/html; charset=utf-8"
});

const doc = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

function bodyOf(files: CapturedFile[], path: string): string {
  const file = files.find((item) => item.path === path);
  return new TextDecoder().decode(file?.body);
}

describe("the baseline of the pages as imported", () => {
  const imported: CapturedFile[] = [
    page("index.html", doc("Home", '<p>Welcome</p><a href="/news/">News</a><img src="/a.png">')),
    page("news/index.html", doc("News", "<p>Latest &amp; greatest</p>")),
    page("news/page/2/index.html", doc("News 2", "<p>Older &#8212; items</p>")),
    page("about/index.html", doc("About", "<p>\u00fc \u2713 \ud83d\ude00</p>")),
    {
      path: "broken.html",
      body: new Uint8Array([0x3c, 0x68, 0xed, 0xa0, 0x80]),
      contentType: "text/html"
    },
    page("_inc/header.html", "<header>Header</header>"),
    { path: "style.css", body: encoder.encode("body{}"), contentType: "text/css" }
  ];

  const finished = (): ImportResult => ({
    pages: [
      page("index.html", doc("Home", "<p>Welcome</p>")),
      page("about/index.html", doc("About", "<p>About us</p>")),
      page(
        ".flagstage/listings.json",
        JSON.stringify({ groups: [{ output: "news/page/{n}/index.html", landing: "/news/" }] })
      )
    ],
    assets: [],
    redirects: [{ fromPath: "/news/page/2/", toPath: "/news/", source: "test" }],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: 3, assets: 0 }
  });

  it("is the same files whether the pages are kept or only their inventory", () => {
    const kept = addBaseline(finished(), originalPages(imported));
    const inventoried = addInventoryBaseline(finished(), inventoryOriginals(imported));
    expect(inventoried.pages.map((file) => file.path)).toEqual(kept.pages.map((file) => file.path));
    for (const path of [".flagstage/baseline.json", ".flagstage/covered.json"]) {
      expect(bodyOf(inventoried.pages, path)).toBe(bodyOf(kept.pages, path));
    }
  });

  it("lists what the build replaced as covered, and leaves out what is not a content page", () => {
    const result = addInventoryBaseline(finished(), inventoryOriginals(imported));
    const baseline = JSON.parse(bodyOf(result.pages, ".flagstage/baseline.json")) as {
      pages: Array<{ path: string }>;
      covered: Array<{ path: string; by: string; to?: string }>;
    };
    expect(baseline.pages.map((item) => item.path)).toEqual([
      "about/index.html",
      "index.html",
      "news/index.html",
      "news/page/2/index.html"
    ]);
    expect(baseline.covered).toEqual([
      { path: "news/index.html", by: "listing" },
      { path: "news/page/2/index.html", by: "redirect", to: "/news/" }
    ]);
    expect(JSON.parse(bodyOf(result.pages, ".flagstage/covered.json"))).toEqual({
      paths: ["news/index.html", "news/page/2/index.html"]
    });
  });
});
