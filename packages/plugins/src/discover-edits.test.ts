import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { detached } from "./facts";
import { applyPageEdits, discoverPlugins, findRanges } from "./discover";
import { registerPlugin, unregisterPlugin } from "./registry";
import type { DiscoverPage } from "./types";

const PLACEHOLDER = /<aside>[^<]*<\/aside>/g;

function register(): void {
  registerPlugin({
    id: "swap",
    label: "Swap",
    version: "1",
    settings: z.object({}),
    hooks: {
      discover(found) {
        return findRanges(found.html, PLACEHOLDER).map(({ region }) => ({
          confidence: 0.9,
          region,
          label: "aside",
          replacement: "<!--swapped-->"
        }));
      }
    }
  });
}

const page = (path: string, body: string): DiscoverPage => ({
  path,
  html: `<html><body>${body}</body></html>`
});

afterEach(() => unregisterPlugin("swap"));

describe("page edits from discovery", () => {
  it("lists the edits of each replaced page, and applying them gives the replaced page", () => {
    register();
    const result = discoverPlugins({
      importer: "test",
      pages: [
        page("a.html", "<aside>one</aside><p>x</p><aside>two</aside>"),
        page("b.html", "<p>nothing to replace</p>"),
        page("c.html", "<aside>three</aside>")
      ]
    });
    expect([...result.edits.keys()].sort()).toEqual(["a.html", "c.html"]);
    expect(result.edits.get("a.html")).toHaveLength(2);
    expect(result.replaced.get("a.html")).toBe(
      "<html><body><!--swapped--><p>x</p><!--swapped--></body></html>"
    );
    for (const [path, edits] of result.edits) {
      const source =
        path === "a.html"
          ? page(path, "<aside>one</aside><p>x</p><aside>two</aside>")
          : page(path, "<aside>three</aside>");
      expect(applyPageEdits(source.html, edits)).toBe(result.replaced.get(path));
    }
    expect([...result.replaced.keys()].sort()).toEqual(["a.html", "c.html"]);
  });

  it("does not change the edits it was given", () => {
    const edits = [
      { start: 0, end: 1, with: "A" },
      { start: 2, end: 3, with: "B" }
    ];
    expect(applyPageEdits("xyz", edits)).toBe("AyB");
    expect(edits.map((edit) => edit.start)).toEqual([0, 2]);
  });
});

describe("a fact copied out of a page", () => {
  it("is equal to what was read, including a lone surrogate", () => {
    for (const value of [
      "",
      "plain",
      "caf\u00e9 \u2713 \u{1f600}",
      "lone \ud800 surrogate",
      "a\u2028b"
    ]) {
      expect(detached(value)).toBe(value);
    }
  });
});
