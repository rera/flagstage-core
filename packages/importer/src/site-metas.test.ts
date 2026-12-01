import { PLUGINS_PATH } from "@flagstage/plugins";
import { describe, expect, it } from "vitest";

import { mapSiteMetas } from "./site-metas";
import type { CapturedFile, ImportResult } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();

const SITE_NAME = '<meta property="og:site_name" content="Acme Harbor">';

const file = (path: string, text: string): CapturedFile => ({
  path,
  body: enc.encode(text),
  contentType: "text/html"
});

function run(heads: string[], tail = ""): Map<string, string> {
  const pages = heads.map((head, n) =>
    file(
      `p${n}/index.html`,
      `<!doctype html><html>${head}<body><h1>Page ${n}</h1>${tail}</body></html>`
    )
  );
  const result: ImportResult = {
    pages,
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
  return new Map(mapSiteMetas(result).pages.map((entry) => [entry.path, dec.decode(entry.body)]));
}

describe("mapSiteMetas, finding the head", () => {
  it("reads the head past a </head> in a comment or script", () => {
    const out = run([
      `<head><!-- </head> -->${SITE_NAME}<title>A</title></head>`,
      `<head><script>var h = '</head>';</script>${SITE_NAME}<title>B</title></head>`,
      `<HEAD>${SITE_NAME}<TITLE>C</TITLE></HEAD>`
    ]);
    for (const [path, html] of out) {
      if (path === PLUGINS_PATH) continue;
      expect(html).not.toContain("og:site_name");
    }
    expect(out.get(PLUGINS_PATH)).toContain("Acme Harbor");
    expect(out.get("p0/index.html")).toContain("<!-- </head> -->");
    expect(out.get("p1/index.html")).toContain("var h = '</head>';");
  });

  it("reads the head's tags past a stray element that closed it early", () => {
    const stray = '<div id="fb-root"></div>';
    const out = run([
      `<head><meta charset="utf-8">${stray}${SITE_NAME}<title>A</title></head>`,
      `<head><meta charset="utf-8">${stray}${SITE_NAME}<title>B</title></head>`
    ]);
    expect(out.get(PLUGINS_PATH)).toContain("Acme Harbor");
    for (const path of ["p0/index.html", "p1/index.html"]) {
      expect(out.get(path)).not.toContain("og:site_name");
      expect(out.get(path)).toContain(stray);
    }
  });

  it("leaves a tag in the body alone, and a page with no head as it is", () => {
    const out = run([`<head><title>A</title></head>`, `<head><title>B</title></head>`], SITE_NAME);
    expect(out.get("p0/index.html")).toContain(SITE_NAME);
    expect(out.has(PLUGINS_PATH)).toBe(false);
    const headless = run([
      `<!-- <head>${SITE_NAME}</head> -->`,
      `<!-- <head>${SITE_NAME}</head> -->`
    ]);
    expect(headless.has(PLUGINS_PATH)).toBe(false);
  });
});
