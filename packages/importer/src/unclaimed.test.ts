import { describe, expect, it } from "vitest";

import type { Claim } from "@flagstage/plugins";

import { unclaimedAreas } from "./unclaimed";

const area = (id: string, kind: string) =>
  `<div data-flagstage-area="${id}" data-flagstage-kind="${kind}"></div>`;

const claim = (page: string, start: number, end: number): Claim => ({
  plugin: "p",
  page,
  confidence: 1,
  region: { kind: "range", start, end }
});

describe("unclaimedAreas", () => {
  it("lists a marker that no claim overlaps, and skips one that a claim covers", () => {
    const html = `<p>x</p>${area("video:1", "video")}${area("form:1", "form")}`;
    const start = html.indexOf(area("video:1", "video"));
    const rows = unclaimedAreas(
      [{ path: "a/index.html", html }],
      [claim("a/index.html", start, start + area("video:1", "video").length)]
    );
    expect(rows).toEqual([
      expect.objectContaining({
        page: "a/index.html",
        kind: "form",
        detail: expect.stringContaining("form:1")
      })
    ]);
  });

  it("counts a claim inside the marker, such as a script in embedded markup, as taking it", () => {
    const html = `<div data-flagstage-area="embed:1" data-flagstage-kind="embed"><script src="x"></script></div>`;
    const inner = html.indexOf("<script");
    expect(
      unclaimedAreas([{ path: "a.html", html }], [claim("a.html", inner, inner + 10)])
    ).toEqual([]);
  });

  it("reports an area repeated across pages once, and ignores a claim on another page", () => {
    const pages = ["a", "b", "c"].map((name) => ({
      path: `${name}/index.html`,
      html: `<p>x</p>${area("template:related", "related")}`
    }));
    const rows = unclaimedAreas(pages, [claim("b/index.html", 0, 5)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ page: "a/index.html", kind: "related" });
    expect(rows[0]?.detail).toContain("and on 2 more pages");
  });
});
