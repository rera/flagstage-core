import { describe, expect, it } from "vitest";

import {
  matchesOriginPath,
  parseEdgeRules,
  parseOrigin,
  resolveEdge,
  resolveOrigin,
  serializeEdgeRules,
  validOriginPath
} from "./edge";
import type { EdgeRule } from "./types";

const q = (search: string) => new URLSearchParams(search);

describe("resolveEdge", () => {
  const rules: EdgeRule[] = [
    { kind: "redirect", from: "/old", to: "/new", status: 302 },
    { kind: "rewrite", from: "/a", to: "/b/index.html" },
    {
      kind: "query-rewrite",
      path: "/stories/all",
      param: "offset",
      mode: "offset",
      size: 12,
      to: "/stories/all/page/{n}/"
    },
    { kind: "query-rewrite", path: "/blog", param: "page", mode: "page", to: "/blog/page/{n}/" }
  ];

  it("redirects and rewrites exact paths, with or without a trailing slash", () => {
    expect(resolveEdge(rules, "/old/", q(""))).toEqual({
      type: "redirect",
      to: "/new",
      status: 302
    });
    expect(resolveEdge(rules, "/a", q(""))).toEqual({ type: "rewrite", path: "/b/index.html" });
    expect(resolveEdge(rules, "/nothing", q(""))).toBeNull();
  });

  it("maps ?offset= to a numbered page and leaves page one alone", () => {
    expect(resolveEdge(rules, "/stories/all", q("offset=24"))).toEqual({
      type: "rewrite",
      path: "/stories/all/page/3/"
    });
    expect(resolveEdge(rules, "/stories/all", q("offset=12"))?.type).toBe("rewrite");
    expect(resolveEdge(rules, "/stories/all", q("offset=11"))).toEqual({
      type: "redirect",
      to: "/stories/all",
      status: 301
    });
    expect(resolveEdge(rules, "/stories/all", q("offset=13&campaign=x"))).toEqual({
      type: "redirect",
      to: "/stories/all?offset=12&campaign=x",
      status: 301
    });
    expect(resolveEdge(rules, "/stories/all", q("offset=0"))).toBeNull();
    expect(resolveEdge(rules, "/stories/all", q(""))).toBeNull();
  });

  it("maps ?page= and ignores values that are not whole numbers", () => {
    expect(resolveEdge(rules, "/blog", q("page=4"))).toEqual({
      type: "rewrite",
      path: "/blog/page/4/"
    });
    expect(resolveEdge(rules, "/blog", q("page=1"))).toBeNull();
    expect(resolveEdge(rules, "/blog", q("page=-2"))).toBeNull();
    expect(resolveEdge(rules, "/blog", q("page=2.5"))).toBeNull();
    expect(resolveEdge(rules, "/blog", q("page=abc"))).toBeNull();
  });

  it("round trips through the edge file and drops junk", () => {
    expect(parseEdgeRules(serializeEdgeRules(rules))).toEqual(rules);
    expect(parseEdgeRules("not json")).toEqual([]);
    expect(parseEdgeRules('{"version":2,"rules":[]}')).toEqual([]);
    expect(parseEdgeRules('{"version":1,"rules":[{"kind":"nope"},5]}')).toEqual([]);
    expect(
      parseEdgeRules(
        '{"version":1,"rules":[{"kind":"redirect"},{"kind":"rewrite","from":"/a"},{"kind":"query-rewrite","path":"/a","param":"offset","mode":"offset","to":"/a/{n}"}]}'
      )
    ).toEqual([]);
  });
});

describe("origin routes", () => {
  it("matches an exact path or a prefix, and not the prefix itself without a slash", () => {
    expect(matchesOriginPath("/app/*", "/app/")).toBe(true);
    expect(matchesOriginPath("/app/*", "/app/x/y")).toBe(true);
    expect(matchesOriginPath("/app/*", "/app")).toBe(false);
    expect(matchesOriginPath("/app/*", "/apple/x")).toBe(false);
    expect(matchesOriginPath("/app", "/app")).toBe(true);
    expect(matchesOriginPath("/app", "/app/x")).toBe(false);
  });

  it("validates paths and origins", () => {
    expect(validOriginPath("/app/*")).toBe(true);
    expect(validOriginPath("/_next/static/*")).toBe(true);
    expect(validOriginPath("/*")).toBe(false);
    expect(validOriginPath("/app/")).toBe(false);
    expect(validOriginPath("/app?x=1")).toBe(false);
    expect(validOriginPath("/ap*p")).toBe(false);
    expect(parseOrigin("https://app.example.com")).toMatchObject({
      origin: "https://app.example.com",
      hostname: "app.example.com",
      port: 443,
      protocol: "https"
    });
    expect(parseOrigin("https://app.example.com:8443/")?.port).toBe(8443);
    expect(parseOrigin("http://localhost:4010")?.port).toBe(4010);
    expect(parseOrigin("https://app.example.com/path")).toBeNull();
    expect(parseOrigin("https://app.example.com?x=1")).toBeNull();
    expect(parseOrigin("nope")).toBeNull();
  });

  it("takes the first matching route, and survives a round trip through the edge file", () => {
    const rules: EdgeRule[] = [
      { kind: "origin", path: "/app/admin", origin: "https://admin.example.com" },
      { kind: "origin", path: "/app/*", origin: "https://app.example.com" },
      { kind: "origin", path: "/bad", origin: "https://app.example.com/with/path" } as EdgeRule
    ];
    const parsed = parseEdgeRules(serializeEdgeRules(rules));
    expect(parsed).toHaveLength(2);
    expect(resolveOrigin(parsed, "/app/admin")?.origin).toBe("https://admin.example.com");
    expect(resolveOrigin(parsed, "/app/other")?.origin).toBe("https://app.example.com");
    expect(resolveOrigin(parsed, "/bad")).toBeNull();
  });
});
