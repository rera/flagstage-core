import { describe, expect, it } from "vitest";

import { edgeAction, edgeHeaders as devHeaders } from "../../../script/dev-sites-edge.mjs";
import { edgeHeaders, resolveEdge } from "./edge";
import type { EdgeRule } from "./types";

const rules: EdgeRule[] = [
  { kind: "redirect", from: "/exact", to: "/new" },
  { kind: "redirect", from: "/old/*", to: "/new/$1", keepQuery: true },
  { kind: "redirect", from: "/a/*/b/*", to: "/b/$2/$1", status: 302 },
  { kind: "redirect", from: "/?p=7", to: "/seven" },
  { kind: "redirect", from: "/blog*", to: "https://blog.example.com$1" },
  { kind: "redirect", from: "/*", to: "/$1" },
  { kind: "gone", from: "/retired/*" },
  { kind: "response-header", name: "X-Robots-Tag", value: "noindex", unlessHosts: ["live.test"] }
];

const requests: Array<[string, string]> = [
  ["/exact", ""],
  ["/exact/", ""],
  ["/old/x/y", "a=1"],
  ["/a/1/b/2", ""],
  ["/", "p=7"],
  ["/", ""],
  ["//evil.example/x", ""],
  ["/blog/post", ""],
  ["/blog@evil.example/x", ""],
  ["/retired/page", ""],
  ["/caf%C3%A9", ""],
  ["/go/a b", ""]
];

describe("the dev server's edge rules", () => {
  it("agree with resolveEdge on redirects, patterns, and gone", () => {
    for (const [path, search] of requests) {
      const query = new URLSearchParams(search);
      const real = resolveEdge(rules, path, query);
      const dev = edgeAction(rules, path, query);
      if (real === null) expect(dev, path).toBeNull();
      else if (real.type === "redirect") {
        expect(dev, path).toEqual({ redirect: real.to, status: real.status });
      } else if (real.type === "rewrite") expect(dev, path).toEqual({ rewrite: real.path });
      else expect(dev, path).toEqual({ gone: true });
    }
  });

  it("add the same headers", () => {
    for (const host of ["live.test", "LIVE.test:8088", "preview.test"]) {
      expect(devHeaders(rules, host), host).toEqual(edgeHeaders(rules, host));
    }
  });
});
