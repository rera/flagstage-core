import { describe, expect, it } from "vitest";
import { shellNavSchema, resolveShellNav } from "./navigation";

describe("shell navigation", () => {
  it("has no default additions or visibility controls", () => {
    expect(resolveShellNav()).toEqual({});
    expect(shellNavSchema.safeParse({ hidePeople: true }).success).toBe(false);
  });
  it.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "//example.org",
    "/\\example.org",
    "/\t/host",
    "https:///example.org",
    "http://",
    "https://example.org:99999",
    "https://user@example.org",
    "/%zz",
    "/# bad",
    "/..//example.org",
    "relative",
    "/{unknown}",
    "https://{siteId}.example.org"
  ])("rejects %s", (url) => {
    for (const nav of [
      { sitesHref: url },
      { extraAccountLinks: [{ label: "Link", href: url }] },
      { extraSiteLinks: [{ label: "Link", hrefTemplate: url }] }
    ]) {
      expect(shellNavSchema.safeParse(nav).success).toBe(false);
    }
  });
  it("encodes every substitution and checks the result", () => {
    const nav = {
      extraSiteLinks: [
        { label: "View", hrefTemplate: "https://example.org/{accountSlug}/{siteId}?id={siteId}" }
      ]
    };
    expect(
      resolveShellNav(nav, { siteId: "one/?#", accountSlug: "two words" }).extraSiteLinks?.[0]?.href
    ).toBe("https://example.org/two%20words/one%2F%3F%23?id=one%2F%3F%23");
    expect(() => resolveShellNav(nav, { siteId: "a", accountSlug: "" })).toThrow();
  });
});
