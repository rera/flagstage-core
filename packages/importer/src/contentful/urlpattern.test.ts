import { describe, expect, it } from "vitest";

import { expandPattern } from "./urlpattern";

const entry = {
  id: "abc123",
  type: "story",
  fields: { slug: "my-slug", route: "partner/garden", empty: "", n: 7 },
  date: "2026-03-09T12:00:00Z"
};

describe("URL patterns", () => {
  it.each([
    ["/story/{slug}", "/story/my-slug"],
    ["/{route}/{slug}", "/partner/garden/my-slug"],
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
    expect(expandPattern("/story/{slug}", bad)).toBeNull();
    const query = { ...entry, fields: { slug: "a?b=c#d" } };
    expect(expandPattern("/story/{slug}", query)).toBe("/story/a%3Fb%3Dc%23d");
  });

  it.each(["%2e%2e%2fsecret", "%2e%2e", "a/%2E%2E/b", "..%2Fsecret", "%2e%2e%5csecret"])(
    "rejects a value that decodes to a parent segment: %s",
    (slug) => {
      expect(expandPattern("/story/{slug}", { ...entry, fields: { slug } })).toBeNull();
    }
  );

  it("splits a value on encoded slashes the same as on plain ones", () => {
    const encoded = { ...entry, fields: { slug: "partner%2Fgarden" } };
    expect(expandPattern("/story/{slug}", encoded)).toBe("/story/partner/garden");
  });
});
