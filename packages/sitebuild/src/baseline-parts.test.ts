import { describe, expect, it } from "vitest";

import {
  coverBaseline,
  coverPaths,
  serializeBaseline,
  serializeBaselinePage,
  serializeBaselineParts,
  type BaselinePage
} from "./index";

function pages(count: number): BaselinePage[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `p${index}/index.html`,
    text:
      index % 3 === 0
        ? []
        : [`one \u2028 ${index}`, 'quote " and \\ back\nnewline', "ü ✓ 😀 \ud800"],
    links: index % 2 === 1 ? ["/a/", "/b/"] : [],
    images: index % 4 === 0 ? ["/x.png"] : [],
    sha256: "ab".repeat(32)
  }));
}

describe("a baseline written from its pages one at a time", () => {
  it("is the same bytes as serializing the whole baseline", () => {
    const redirects = [{ fromPath: "/p0/", toPath: "/q/" }];
    for (const count of [0, 1, 2, 7]) {
      const list = pages(count);
      const baseline = coverBaseline(
        list,
        list.slice(0, 2).map((page) => page.path),
        redirects
      );
      const parts = serializeBaselineParts(list.map(serializeBaselinePage), baseline.covered);
      expect(Buffer.from(parts).equals(Buffer.from(serializeBaseline(baseline)))).toBe(true);
    }
  });

  it("is the same bytes when nothing is covered", () => {
    const list = pages(3);
    const baseline = coverBaseline(list, [], []);
    const parts = serializeBaselineParts(list.map(serializeBaselinePage), baseline.covered);
    expect(Buffer.from(parts).equals(Buffer.from(serializeBaseline(baseline)))).toBe(true);
  });

  it("covers the same paths from the paths alone", () => {
    const list = pages(5);
    const removed = [list[1]?.path ?? "", list[3]?.path ?? ""];
    const redirects = [{ fromPath: "/p3/", toPath: "/moved/" }];
    expect(
      coverPaths(
        list.map((page) => page.path),
        removed,
        redirects
      )
    ).toEqual(coverBaseline(list, removed, redirects).covered);
  });
});
