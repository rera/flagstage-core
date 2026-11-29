import { describe, expect, it } from "vitest";

import { expandPattern } from "./urlpattern";

const entry = {
  id: "abc123",
  type: "story",
  fields: { slug: "my-slug", route: "partner/golf", empty: "", n: 7 },
  date: "2026-03-09T12:00:00Z"
};

describe("URL patterns", () => {
  it.each([
    ["/story/{slug}", "/story/my-slug"],
    ["/{route}/{slug}", "/partner/golf/my-slug"],
    ["/{missing|slug}", "/my-slug"],
    ["/{empty|n}", "/7"],
    ["/news/{yyyy}/{mm}/{dd}/{slug}", "/news/2026/03/09/my-slug"],
    ["/{type}/{id}", "/story/abc123"],
    ["/stories", "/stories"],
    ["story/{slug}/", "/story/my-slug"]
  ])("%s -> %s", (pattern, expected) => {
    expect(expandPattern(pattern, entry)).toBe(expected);
  });

  it("gives no path when a field has no value", () => {
    expect(expandPattern("/story/{missing}", entry)).toBeNull();
    expect(expandPattern("/story/{empty}", entry)).toBeNull();
    expect(expandPattern("/{yyyy}", { ...entry, date: undefined })).toBeNull();
  });

  it("cannot climb out of the site or smuggle a query", () => {
    const bad = { ...entry, fields: { slug: "../../etc/passwd" } };
    expect(expandPattern("/story/{slug}", bad)).toBe("/story/etc/passwd");
    const query = { ...entry, fields: { slug: "a?b=c#d" } };
    expect(expandPattern("/story/{slug}", query)).toBe("/story/a%3Fb%3Dc%23d");
  });
});
