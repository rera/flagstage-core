import { describe, expect, it } from "vitest";

import { edgeHeaders, parseEdgeRules, resolveEdge, serializeEdgeRules } from "./edge";
import type { EdgeRule } from "./types";

const none = new URLSearchParams();

describe("wildcard redirects", () => {
  const rules: EdgeRule[] = [
    { kind: "redirect", from: "/old/*", to: "/new/$1", keepQuery: true },
    { kind: "redirect", from: "/archive/*/story/*", to: "/s/$2/in/$1", status: 302 },
    { kind: "redirect", from: "/exact", to: "https://example.com/elsewhere" }
  ];

  it("fills $1 from what the star matched, slashes included", () => {
    expect(resolveEdge(rules, "/old/a/b/c", none)).toEqual({
      type: "redirect",
      to: "/new/a/b/c",
      status: 301
    });
    expect(resolveEdge(rules, "/old/", none)).toEqual({
      type: "redirect",
      to: "/new/",
      status: 301
    });
  });

  it("takes one capture per star, in order", () => {
    expect(resolveEdge(rules, "/archive/2020/story/final", none)).toEqual({
      type: "redirect",
      to: "/s/final/in/2020",
      status: 302
    });
  });

  it("matches an exact path with or without a trailing slash", () => {
    for (const path of ["/exact", "/exact/"]) {
      expect(resolveEdge(rules, path, none)).toEqual({
        type: "redirect",
        to: "https://example.com/elsewhere",
        status: 301
      });
    }
  });

  it("does not match a path that only shares a prefix", () => {
    expect(resolveEdge(rules, "/older/x", none)).toBeNull();
    expect(resolveEdge(rules, "/old", none)).toBeNull();
  });

  it("keeps the query string only when the rule asks to", () => {
    expect(resolveEdge(rules, "/old/x", new URLSearchParams("a=1&b=2"))).toMatchObject({
      to: "/new/x?a=1&b=2"
    });
    expect(resolveEdge(rules, "/archive/1/story/2", new URLSearchParams("a=1"))).toMatchObject({
      to: "/s/2/in/1"
    });
  });

  it("matches a percent-encoded path against a decoded rule", () => {
    const decoded: EdgeRule[] = [{ kind: "redirect", from: "/café", to: "/cafe" }];
    expect(resolveEdge(decoded, "/caf%C3%A9", none)).toMatchObject({ to: "/cafe" });
  });

  it("cannot be turned into an open redirect by a leading double slash", () => {
    const open: EdgeRule[] = [{ kind: "redirect", from: "/*", to: "/$1" }];
    const action = resolveEdge(open, "//evil.example/path", none);
    expect(action).toMatchObject({ type: "redirect" });
    expect((action as { to: string }).to.startsWith("//")).toBe(false);
    const slashes = resolveEdge(open, "/\\evil.example", none);
    expect((slashes as { to: string }).to).not.toMatch(/^[/\\]{2}/);
  });

  it("cannot be sent to another host by what a star matched", () => {
    const away: EdgeRule[] = [
      { kind: "redirect", from: "/blog*", to: "https://blog.example.com$1" }
    ];
    expect(resolveEdge(away, "/blog/post", none)).toMatchObject({
      to: "https://blog.example.com/post"
    });
    for (const path of ["/blog@evil.example/x", "/blog.evil.example/x", "/blog%40evil.example"]) {
      const action = resolveEdge(away, path, none);
      if (action?.type === "redirect") {
        expect(new URL(action.to).host, path).toBe("blog.example.com");
      }
    }
  });

  it("encodes characters that cannot go in a header", () => {
    const action = resolveEdge(
      [{ kind: "redirect", from: "/go/*", to: "/to/$1" }],
      "/go/a b\r\nSet-Cookie: x=1",
      none
    ) as { to: string };
    expect(action.to).not.toMatch(/[\r\n ]/);
  });

  it("matches on query parameters when the rule has them", () => {
    const wp: EdgeRule[] = [{ kind: "redirect", from: "/?p=42", to: "/news/hello/" }];
    expect(resolveEdge(wp, "/", new URLSearchParams("p=42"))).toMatchObject({
      to: "/news/hello/"
    });
    expect(resolveEdge(wp, "/", new URLSearchParams("p=43"))).toBeNull();
    expect(resolveEdge(wp, "/", none)).toBeNull();
  });

  it("stays fast on a long path with many stars", () => {
    const rule: EdgeRule = { kind: "redirect", from: "/*a*a*a*a*b", to: "/x" };
    const started = Date.now();
    expect(resolveEdge([rule], `/${"a".repeat(8000)}`, none)).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("applies the first rule that matches, exact rules first when the plugin orders them", () => {
    const ordered: EdgeRule[] = [
      { kind: "redirect", from: "/old/special", to: "/special" },
      { kind: "redirect", from: "/old/*", to: "/new/$1" }
    ];
    expect(resolveEdge(ordered, "/old/special", none)).toMatchObject({ to: "/special" });
    expect(resolveEdge(ordered, "/old/other", none)).toMatchObject({ to: "/new/other" });
  });

  it("resolves a few hundred rules, wildcards included", () => {
    const many: EdgeRule[] = [];
    for (let i = 0; i < 400; i += 1) {
      many.push(
        i % 5 === 0
          ? { kind: "redirect", from: `/section-${i}/*`, to: `/moved-${i}/$1` }
          : { kind: "redirect", from: `/page-${i}`, to: `/new-page-${i}` }
      );
    }
    expect(resolveEdge(many, "/page-399", none)).toMatchObject({ to: "/new-page-399" });
    expect(resolveEdge(many, "/section-200/deep/path", none)).toMatchObject({
      to: "/moved-200/deep/path"
    });
    expect(resolveEdge(many, "/page-400", none)).toBeNull();
  });
});

describe("gone", () => {
  it("answers gone for an exact path and for a pattern", () => {
    const rules: EdgeRule[] = [
      { kind: "gone", from: "/retired" },
      { kind: "gone", from: "/contest/2019/*" }
    ];
    expect(resolveEdge(rules, "/retired", none)).toEqual({ type: "gone" });
    expect(resolveEdge(rules, "/contest/2019/entry", none)).toEqual({ type: "gone" });
    expect(resolveEdge(rules, "/contest/2020/entry", none)).toBeNull();
  });
});

describe("response headers", () => {
  const rules: EdgeRule[] = [
    {
      kind: "response-header",
      name: "X-Robots-Tag",
      value: "noindex",
      unlessHosts: ["www.example.com"]
    }
  ];

  it("applies to every host except the ones it names", () => {
    expect(edgeHeaders(rules, "staging.example.com")).toEqual({ "X-Robots-Tag": "noindex" });
    expect(edgeHeaders(rules, "WWW.example.com:8080")).toEqual({});
  });

  it("is not a redirect, a rewrite, or a gone", () => {
    expect(resolveEdge(rules, "/", none)).toBeNull();
  });
});

describe("edge file", () => {
  it("keeps the new kinds and drops malformed ones", () => {
    const text = serializeEdgeRules([
      { kind: "redirect", from: "/a/*", to: "/b/$1", keepQuery: true },
      { kind: "gone", from: "/c" },
      { kind: "response-header", name: "X-Robots-Tag", value: "noindex", unlessHosts: ["a.test"] }
    ]);
    expect(parseEdgeRules(text)).toHaveLength(3);
    const bad = JSON.stringify({
      version: 1,
      rules: [
        { kind: "response-header", name: "bad name", value: "x" },
        { kind: "response-header", name: "X-A", value: "a\r\nb" },
        { kind: "gone" },
        { kind: "redirect", from: "/a", to: "/b", keepQuery: "yes" }
      ]
    });
    expect(parseEdgeRules(bad)).toEqual([]);
  });
});
