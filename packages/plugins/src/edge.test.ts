import { describe, expect, it } from "vitest";

import { parseEdgeRules, resolveEdge, serializeEdgeRules } from "./edge";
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
