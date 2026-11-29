import { describe, expect, it } from "vitest";

import { PluginBuild, serializeEdgeRules, type EdgeRule } from "@flagstage/plugins";
import { MemoryBlobStore } from "@flagstage/storage";

import { EDGE_KEY_PREFIX, planEdgeKeys, publishEdgeRules, readEdgeRules } from "./edge";
import { RedirectMapError, memoryRedirectStore } from "./redirects";

const rules: EdgeRule[] = [
  { kind: "redirect", from: "/old/", to: "/new", status: 302 },
  { kind: "rewrite", from: "/shop", to: "/store/index.html" },
  {
    kind: "query-rewrite",
    path: "/stories/",
    param: "offset",
    mode: "offset",
    size: 12,
    to: "/stories/page/{n}/"
  },
  { kind: "origin", path: "/app/*", origin: "https://app.example.com:8443" }
];

describe("planEdgeKeys", () => {
  it("writes per-host keys for every rule kind", () => {
    const keys = planEdgeKeys(["a.example.com"], rules);
    expect(Object.fromEntries(keys)).toEqual({
      "@r:a.example.com/old": "302 /new",
      "@w:a.example.com/shop": "/store/index.html",
      "@q:a.example.com/stories": JSON.stringify([
        { p: "offset", m: "o", s: 12, t: "/stories/page/{n}/" }
      ]),
      "@o:a.example.com": JSON.stringify([{ p: "/app/*", d: "app.example.com", n: 8443 }]),
      "@e:a.example.com": "oqrw"
    });
  });

  it("keeps every key under its own hostname, so another site is not reached", () => {
    const keys = planEdgeKeys(["a.example.com", "b.example.com"], rules.slice(3));
    for (const key of keys.keys()) expect(key).toMatch(/^@[a-z]:(a|b)\.example\.com$/);
    expect(keys.get("@o:a.example.com")).toBe(keys.get("@o:b.example.com"));
  });

  it("writes no key for a path without a leading slash, which could name another hostname", () => {
    const keys = planEdgeKeys(
      ["example.co"],
      [
        { kind: "redirect", from: "m/promo", to: "https://elsewhere.example.net/" },
        { kind: "rewrite", from: "m/shop", to: "/x.html" },
        { kind: "query-rewrite", path: "m/blog", param: "page", mode: "page", to: "/p/{n}/" }
      ]
    );
    expect([...keys.keys()].filter((key) => key.includes("example.com"))).toEqual([]);
  });

  it("writes no key for a rule the viewer-request function cannot apply", () => {
    const keys = planEdgeKeys(
      ["a.example.com"],
      [
        { kind: "redirect", from: "/a/*/b/*", to: "/new/$1/$2" },
        { kind: "redirect", from: "/mid/*/end", to: "/new/$1" },
        { kind: "redirect", from: "/go/*", to: "https://$1" },
        { kind: "redirect", from: "/?p=42", to: "/news/hello/" },
        { kind: "gone", from: "/retired" },
        { kind: "response-header", name: "X-Robots-Tag", value: "noindex" },
        { kind: "redirect", from: "/exact", to: "/there" }
      ]
    );
    expect(Object.fromEntries(keys)).toEqual({
      "@r:a.example.com/exact": "301 /there",
      "@e:a.example.com": "r"
    });
  });

  it("writes a prefix key for a pattern with one trailing wildcard, and keeps the query when asked", () => {
    const keys = planEdgeKeys(
      ["a.example.com"],
      [
        { kind: "redirect", from: "/old/*", to: "/new/$1", keepQuery: true },
        { kind: "redirect", from: "/docs/guide/*", to: "https://docs.example.org/$1", status: 302 },
        { kind: "redirect", from: "/exact", to: "/there", status: 308, keepQuery: true }
      ]
    );
    expect(Object.fromEntries(keys)).toEqual({
      "@p:a.example.com/old/": "301q /new/$1",
      "@p:a.example.com/docs/guide/": "302 https://docs.example.org/$1",
      "@r:a.example.com/exact": "308q /there",
      "@e:a.example.com": "pr3"
    });
  });

  it("keeps the first rule for a path, as resolveEdge does", () => {
    const keys = planEdgeKeys(
      ["a.example.com"],
      [
        { kind: "rewrite", from: "/x", to: "/first.html" },
        { kind: "rewrite", from: "/x/", to: "/second.html" }
      ]
    );
    expect(keys.get("@w:a.example.com/x")).toBe("/first.html");
  });

  it("writes nothing for a site with no rules", () => {
    expect(planEdgeKeys(["a.example.com"], []).size).toBe(0);
  });

  it("stops with a plain message for an origin CloudFront cannot reach, or a value too large", () => {
    expect(() =>
      planEdgeKeys(
        ["a.example.com"],
        [{ kind: "origin", path: "/app/*", origin: "http://localhost:4010" }]
      )
    ).toThrow(/https/);
    expect(() =>
      planEdgeKeys(["a.example.com"], [{ kind: "rewrite", from: "/x", to: `/${"y".repeat(1100)}` }])
    ).toThrow(RedirectMapError);
  });
});

describe("publishEdgeRules", () => {
  it("replaces a site's keys, deletes stale ones, and leaves everyone else's alone", async () => {
    const store = memoryRedirectStore({
      "a.example.com": "live/a/",
      "a.example.com/old": "/redirect-from-db",
      "@w:a.example.com/gone": "/gone.html",
      "@o:a.example.com": "[]",
      "@e:a.example.com": "o",
      "@w:b.example.com/keep": "/keep.html",
      "@e:b.example.com": "w",
      "@w:other.a.example.com/x": "/x.html"
    });
    await publishEdgeRules({ hosts: ["a.example.com"], rules, store });
    expect(Object.fromEntries(store.entries)).toMatchObject({
      "a.example.com": "live/a/",
      "a.example.com/old": "/redirect-from-db",
      "@w:b.example.com/keep": "/keep.html",
      "@e:b.example.com": "w",
      "@w:other.a.example.com/x": "/x.html",
      "@w:a.example.com/shop": "/store/index.html",
      "@e:a.example.com": "oqrw"
    });
    expect(store.entries.has("@w:a.example.com/gone")).toBe(false);
    expect(store.entries.get("@o:a.example.com")).toContain("app.example.com");
  });

  it("removes every key of the site when the rules are gone, and writes nothing twice", async () => {
    const store = memoryRedirectStore();
    await publishEdgeRules({ hosts: ["a.example.com"], rules, store });
    let updates = 0;
    const update = store.update.bind(store);
    store.update = async (change) => {
      updates += 1;
      await update(change);
    };
    await publishEdgeRules({ hosts: ["a.example.com"], rules, store });
    expect(updates).toBe(0);
    await publishEdgeRules({ hosts: ["a.example.com"], rules: [], store });
    expect([...store.entries.keys()].filter((key) => key.startsWith("@"))).toEqual([]);
  });

  it("refuses to write past the store size", async () => {
    const store = memoryRedirectStore({ "z.example.com": "x".repeat(200) });
    await expect(
      publishEdgeRules({
        hosts: ["a.example.com"],
        rules,
        store,
        limits: { maxKeyBytes: 512, maxValueBytes: 1024, maxStoreBytes: 300 }
      })
    ).rejects.toThrow(/5 MB/);
  });
});

describe("readEdgeRules", () => {
  it("reads the rules a build wrote at the live prefix", async () => {
    const blob = new MemoryBlobStore();
    expect(await readEdgeRules(blob, "live/site")).toEqual([]);
    await blob.put(
      "live/site/_flagstage/edge.json",
      new TextEncoder().encode(serializeEdgeRules(rules)),
      "application/json"
    );
    expect(await readEdgeRules(blob, "live/site/")).toEqual(rules);
  });

  it("compiles what the Origin routes plugin builds", async () => {
    const build = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: {
          "origin-routes": {
            enabled: true,
            settings: { routes: [{ path: "/app/*", origin: "https://app.example.com" }] }
          }
        }
      }),
      readFile: () => null
    });
    const file = build?.finish().find((entry) => entry.path === "_flagstage/edge.json");
    const blob = new MemoryBlobStore();
    await blob.put("live/s/_flagstage/edge.json", new TextEncoder().encode(String(file?.body)));
    const keys = planEdgeKeys(["s.example.com"], await readEdgeRules(blob, "live/s"));
    expect(keys.get(`${EDGE_KEY_PREFIX.origin}s.example.com`)).toBe(
      JSON.stringify([{ p: "/app/*", d: "app.example.com", n: 443 }])
    );
  });
});
