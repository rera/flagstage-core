import { describe, expect, it } from "vitest";

import { parsePluginsFile, PLUGINS_PATH } from "@flagstage/plugins";

import { discoverForImport } from "./discovery";
import type { CapturedFile, ImportResult } from "./types";

const ENC = new TextEncoder();
const TEXT = new TextDecoder();

const page = (path: string, html: string): CapturedFile => ({
  path,
  body: ENC.encode(html),
  contentType: "text/html"
});

function result(pages: CapturedFile[], redirects: ImportResult["redirects"]): ImportResult {
  return {
    pages,
    assets: [],
    redirects,
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
}

function configOf(out: ImportResult) {
  const file = out.pages.find((item) => item.path === PLUGINS_PATH);
  return parsePluginsFile(file ? TEXT.decode(file.body) : null);
}

describe("an importer's redirects reach the Redirects plugin", () => {
  it("whatever the importer, without the importer knowing the plugin", () => {
    const { result: out } = discoverForImport(
      result(
        [page("story/new/index.html", "<html><body>x</body></html>")],
        [{ fromPath: "/story/old", toPath: "/story/new", source: "contentful" }]
      ),
      { importer: "contentful" }
    );
    expect(configOf(out).plugins.redirects).toMatchObject({
      enabled: true,
      settings: { rules: ["/story/old /story/new"] },
      source: "import"
    });
    expect(out.pages.some((item) => item.path.includes("redirect-map"))).toBe(false);
  });

  it("keeps the rules of an earlier import and adds the new slug change", () => {
    const first = discoverForImport(
      result(
        [page("a/index.html", "<html><body>x</body></html>")],
        [{ fromPath: "/old", toPath: "/a", source: "wordpress" }]
      ),
      { importer: "wordpress" }
    );
    const second = discoverForImport(
      result(
        [page("b/index.html", "<html><body>x</body></html>")],
        [{ fromPath: "/a", toPath: "/b", source: "wordpress" }]
      ),
      { importer: "wordpress", existing: configOf(first.result) }
    );
    expect(configOf(second.result).plugins.redirects?.settings).toEqual({
      rules: ["/old /b", "/a /b"]
    });
  });

  it("adds nothing when an import has no redirects", () => {
    const { result: out } = discoverForImport(
      result([page("a/index.html", "<html><body>x</body></html>")], []),
      { importer: "crawl" }
    );
    expect(configOf(out).plugins.redirects).toBeUndefined();
  });
});
