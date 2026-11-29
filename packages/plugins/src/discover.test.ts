import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { parsePluginsFile } from "./config";
import { discoverPlugins, findRanges, type DiscoveryReport } from "./discover";
import { listPlugins, registerPlugin, unregisterPlugin } from "./registry";
import type { DiscoverClaim, DiscoverPage } from "./types";

const YOUTUBE = /<iframe[^>]*src="https:\/\/www\.youtube\.com\/embed\/([\w-]+)"[^>]*><\/iframe>/g;

const frame = (id: string) =>
  `<iframe src="https://www.youtube.com/embed/${id}" width="560"></iframe>`;

const page = (path: string, body: string, extra: Partial<DiscoverPage> = {}): DiscoverPage => ({
  path,
  html: `<html><body>${body}</body></html>`,
  ...extra
});

function registerVideo(overrides: { priority?: number; confidence?: number; id?: string } = {}) {
  registerPlugin({
    id: overrides.id ?? "video",
    label: "Video",
    version: "1",
    priority: overrides.priority,
    settings: z.object({ providers: z.array(z.string()).default([]) }),
    hooks: {
      discover(found) {
        return findRanges(found.html, YOUTUBE).map(({ region, match }) => ({
          confidence: overrides.confidence ?? 0.9,
          region,
          label: "youtube",
          replacement: `<!--#embed provider="youtube" id="${match[1]}" -->`,
          config: { providers: ["youtube"] },
          evidence: `YouTube video ${match[1]} on ${found.path}.`
        }));
      }
    }
  });
}

beforeEach(() => {
  for (const plugin of listPlugins()) unregisterPlugin(plugin.id);
});
afterEach(() => {
  for (const plugin of listPlugins()) unregisterPlugin(plugin.id);
});

describe("one registry, every import source", () => {
  it("claims a region on a public crawl page that has only HTML", () => {
    registerVideo();
    const result = discoverPlugins({
      importer: "public",
      pages: [page("watch/index.html", `<p>Hi</p>${frame("abc123")}`)]
    });
    expect(result.config.plugins.video).toEqual({
      enabled: true,
      settings: { providers: ["youtube"] },
      source: "import"
    });
    expect(result.replaced.get("watch/index.html")).toBe(
      '<html><body><p>Hi</p><!--#embed provider="youtube" id="abc123" --></body></html>'
    );
    expect(result.report.accepted).toHaveLength(1);
    expect(result.report.accepted[0]).toMatchObject({
      plugin: "video",
      label: "youtube",
      region: "range"
    });
  });

  it("lets a plugin read WordPress post data next to the rendered HTML", () => {
    registerPlugin({
      id: "wp-events",
      label: "Events",
      settings: z.object({ postType: z.string().default("") }),
      hooks: {
        discover(found, ctx) {
          if (ctx.importer !== "wordpress" || found.source?.kind !== "wordpress.post") return null;
          const data = found.source.data as { type?: string };
          return data.type === "events"
            ? { confidence: 0.8, config: { postType: "events" }, evidence: "An events post." }
            : null;
        }
      }
    });
    const result = discoverPlugins({
      importer: "wordpress",
      pages: [
        page("e/index.html", "x", {
          source: { kind: "wordpress.post", data: { id: 4, type: "events" } }
        }),
        page("p/index.html", "y", {
          source: { kind: "wordpress.post", data: { id: 5, type: "pages" } }
        })
      ]
    });
    expect(result.report.accepted.map((claim) => claim.page)).toEqual(["e/index.html"]);
    expect(result.config.plugins["wp-events"]?.settings).toEqual({ postType: "events" });
  });

  it("claims a Contentful entry by reference, with no HTML to cut", () => {
    registerPlugin({
      id: "gallery",
      label: "Gallery",
      settings: z.object({ fields: z.array(z.string()).default([]) }),
      hooks: {
        discover(found) {
          if (found.source?.kind !== "contentful.entry") return null;
          const entry = found.source.data as {
            sys: { id: string; contentType: string };
            fields: Record<string, unknown>;
          };
          if (!Array.isArray(entry.fields.gallery)) return null;
          return {
            confidence: 0.9,
            region: {
              kind: "entry",
              id: entry.sys.id,
              type: entry.sys.contentType,
              field: "gallery"
            },
            config: { fields: ["gallery"] }
          };
        }
      }
    });
    const result = discoverPlugins({
      importer: "contentful",
      pages: [
        page("story/one/index.html", "x", {
          source: {
            kind: "contentful.entry",
            data: { sys: { id: "e1", contentType: "story" }, fields: { gallery: [1, 2] } }
          }
        })
      ]
    });
    expect(result.report.accepted[0]).toMatchObject({ region: "entry", entry: "e1" });
    expect(result.replaced.size).toBe(0);
    expect(result.config.plugins.gallery?.settings).toEqual({ fields: ["gallery"] });
  });

  it("includes a plugin registered later, such as a site-private plugin", () => {
    registerVideo();
    const pages = [
      page("a/index.html", frame("one")),
      page("b/index.html", "<div class='board'></div>")
    ];
    const before = discoverPlugins({ importer: "public", pages });
    expect(Object.keys(before.config.plugins)).toEqual(["video"]);
    registerPlugin({
      id: "leaders",
      label: "Leaders",
      settings: z.object({}),
      hooks: {
        discover: (found) =>
          found.html.includes("class='board'")
            ? { confidence: 0.7, config: {}, label: "board" }
            : null
      }
    });
    const after = discoverPlugins({ importer: "public", pages });
    expect(Object.keys(after.config.plugins).sort()).toEqual(["leaders", "video"]);
  });
});

describe("conflicts", () => {
  const same = [page("x/index.html", frame("abc"))];

  it("gives a region to the plugin with the higher priority, even at lower confidence", () => {
    registerVideo({ id: "video", confidence: 0.99 });
    registerVideo({ id: "social", priority: 10, confidence: 0.6 });
    const result = discoverPlugins({ importer: "public", pages: same });
    expect(result.claims.map((claim) => claim.plugin)).toEqual(["social"]);
    expect(result.report.rejected).toHaveLength(1);
    expect(result.report.rejected[0]).toMatchObject({
      plugin: "video",
      reason: expect.stringContaining("Overlaps a claim by social")
    });
    expect(Object.keys(result.config.plugins)).toEqual(["social"]);
  });

  it("breaks an equal priority by confidence, then by plugin id", () => {
    registerVideo({ id: "alpha", confidence: 0.7 });
    registerVideo({ id: "beta", confidence: 0.9 });
    expect(discoverPlugins({ importer: "public", pages: same }).claims[0]?.plugin).toBe("beta");
    registerVideo({ id: "alpha", confidence: 0.9 });
    expect(discoverPlugins({ importer: "public", pages: same }).claims[0]?.plugin).toBe("alpha");
  });

  it("keeps both claims when the regions do not overlap, or one has no region", () => {
    registerVideo({ id: "alpha" });
    registerVideo({ id: "beta" });
    registerPlugin({
      id: "whole",
      label: "Whole page",
      settings: z.object({}),
      hooks: { discover: () => ({ confidence: 0.6, config: {} }) }
    });
    const two = [page("x/index.html", `${frame("a")}<hr>${frame("b")}`)];
    const result = discoverPlugins({ importer: "public", pages: two });
    const byPlugin = (id: string) => result.claims.filter((claim) => claim.plugin === id).length;
    expect(byPlugin("whole")).toBe(1);
    expect(byPlugin("alpha") + byPlugin("beta")).toBe(2);
    expect(result.replaced.get("x/index.html")).toContain('id="a"');
    expect(result.replaced.get("x/index.html")).toContain('id="b"');
    expect(result.replaced.get("x/index.html")).not.toContain("<iframe");
  });

  it("treats entry claims on the same entry and field as a conflict, and different fields as none", () => {
    const entryClaim = (field: string, confidence: number): DiscoverClaim => ({
      confidence,
      region: { kind: "entry", id: "e1", field },
      config: {}
    });
    registerPlugin({
      id: "one",
      label: "One",
      settings: z.object({}),
      hooks: { discover: () => entryClaim("body", 0.9) }
    });
    registerPlugin({
      id: "two",
      label: "Two",
      settings: z.object({}),
      hooks: { discover: () => entryClaim("body", 0.7) }
    });
    registerPlugin({
      id: "three",
      label: "Three",
      settings: z.object({}),
      hooks: { discover: () => entryClaim("hero", 0.7) }
    });
    const result = discoverPlugins({ importer: "contentful", pages: [page("p/index.html", "x")] });
    expect(result.claims.map((claim) => claim.plugin).sort()).toEqual(["one", "three"]);
  });
});

describe("sampling", () => {
  const many = (count: number, withFrameEvery = 0): DiscoverPage[] =>
    Array.from({ length: count }, (_, i) =>
      page(
        i === 0 ? "index.html" : `p/${String(i).padStart(5, "0")}/index.html`,
        withFrameEvery && i % withFrameEvery === 0 ? frame(`v${i}`) : "<p>plain</p>"
      )
    );

  it("scans every page of a small site", () => {
    registerVideo();
    const result = discoverPlugins({ importer: "public", pages: many(30, 3) });
    expect(result.report.pages).toEqual({ total: 30, scanned: 30, sampled: false });
  });

  it("samples a large site in auto mode, always including the home page", () => {
    let scanned = 0;
    registerPlugin({
      id: "count",
      label: "Count",
      settings: z.object({}),
      hooks: {
        discover: () => {
          scanned += 1;
          return null;
        }
      }
    });
    const result = discoverPlugins({
      importer: "public",
      pages: many(2500),
      sampling: { mode: "auto", limit: 2000, size: 100 }
    });
    expect(result.report.pages.sampled).toBe(true);
    expect(scanned).toBeLessThanOrEqual(100);
    expect(scanned).toBeGreaterThan(90);
    expect(result.report.pages.scanned).toBe(scanned);
  });

  it("honors an explicit sample size and 'all'", () => {
    let scanned = 0;
    registerPlugin({
      id: "count",
      label: "Count",
      settings: z.object({}),
      hooks: {
        discover: () => {
          scanned += 1;
          return null;
        }
      }
    });
    discoverPlugins({
      importer: "public",
      pages: many(50),
      sampling: { mode: "sample", size: 10 }
    });
    expect(scanned).toBeLessThanOrEqual(10);
    scanned = 0;
    discoverPlugins({ importer: "public", pages: many(50), sampling: { mode: "all" } });
    expect(scanned).toBe(50);
  });

  it("finds a config-only plugin from a sample but does not scan the rest for it", () => {
    let scanned = 0;
    registerPlugin({
      id: "cfg",
      label: "Cfg",
      settings: z.object({ seen: z.boolean().default(false) }),
      hooks: {
        discover: () => {
          scanned += 1;
          return { confidence: 0.9, config: { seen: true } };
        }
      }
    });
    const result = discoverPlugins({
      importer: "public",
      pages: many(100),
      sampling: { mode: "sample", size: 5 }
    });
    expect(result.config.plugins.cfg?.settings).toEqual({ seen: true });
    expect(scanned).toBeLessThanOrEqual(5);
  });

  it("rescans every page for a plugin that replaces regions, so pages outside the sample are replaced too", () => {
    registerVideo();
    const pages = many(100, 10);
    const result = discoverPlugins({
      importer: "public",
      pages,
      sampling: { mode: "sample", size: 5 }
    });
    expect(result.report.pages).toMatchObject({ total: 100, scanned: 100, sampled: true });
    expect(result.replaced.size).toBe(10);
    for (const html of result.replaced.values()) expect(html).not.toContain("<iframe");
  });
});

describe("quality gates", () => {
  it("drops claims below the minimum confidence and says why", () => {
    registerVideo({ confidence: 0.4 });
    const result = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", frame("x"))]
    });
    expect(result.claims).toEqual([]);
    expect(result.report.rejected[0]?.reason).toMatch(/below 0.5/);
    const lowered = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", frame("x"))],
      minConfidence: 0.3
    });
    expect(lowered.claims).toHaveLength(1);
  });

  it("rejects malformed claims instead of corrupting a page", () => {
    registerPlugin({
      id: "bad",
      label: "Bad",
      settings: z.object({}),
      hooks: {
        discover: () => [
          { confidence: 2 },
          { confidence: 0.9, region: { kind: "range", start: 5, end: 9999 }, replacement: "x" },
          { confidence: 0.9, region: { kind: "range", start: 4, end: 2 } },
          { confidence: 0.9, region: { kind: "entry", id: "e" }, replacement: "x" }
        ]
      }
    });
    const result = discoverPlugins({ importer: "public", pages: [page("a/index.html", "tiny")] });
    expect(result.claims).toEqual([]);
    expect(result.replaced.size).toBe(0);
    expect(result.report.rejected).toHaveLength(4);
  });

  it("records a plugin whose discover throws and keeps going", () => {
    registerPlugin({
      id: "boom",
      label: "Boom",
      settings: z.object({}),
      hooks: {
        discover: () => {
          throw new Error("nope");
        }
      }
    });
    registerVideo();
    const result = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", frame("x"))]
    });
    expect(result.report.failures).toEqual([
      { plugin: "boom", page: "a/index.html", message: "nope" }
    ]);
    expect(result.claims.map((claim) => claim.plugin)).toEqual(["video"]);
  });

  it("drops a plugin whose findings do not fit its settings, with its replacements", () => {
    registerPlugin({
      id: "strict",
      label: "Strict",
      settings: z.object({ size: z.number().min(1).default(1) }),
      hooks: {
        discover: (found) =>
          findRanges(found.html, /<aside>.*?<\/aside>/g).map(({ region }) => ({
            confidence: 0.9,
            region,
            replacement: "<!--#x -->",
            config: { size: 0 }
          }))
      }
    });
    const result = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", "<aside>hi</aside>")]
    });
    expect(result.config.plugins.strict).toBeUndefined();
    expect(result.replaced.size).toBe(0);
    expect(result.report.invalid[0]?.plugin).toBe("strict");
    expect(result.report.rejected[0]?.reason).toMatch(/not valid/);
  });

  it("lets a plugin decline its own findings through importHints", () => {
    registerPlugin({
      id: "picky",
      label: "Picky",
      settings: z.object({}),
      hooks: {
        discover: () => ({
          confidence: 0.9,
          region: { kind: "range", start: 0, end: 4 },
          replacement: ""
        }),
        importHints: (claims) => (claims.length < 2 ? null : { enabled: true })
      }
    });
    const result = discoverPlugins({ importer: "public", pages: [page("a/index.html", "text")] });
    expect(result.config.plugins.picky).toBeUndefined();
    expect(result.replaced.size).toBe(0);
    expect(result.report.rejected[0]?.reason).toMatch(/declined/);
  });

  it("merges claim configs by confidence by default, and passes page readers to importHints", () => {
    let paths: readonly string[] = [];
    let first: string | null = null;
    registerPlugin({
      id: "merge",
      label: "Merge",
      settings: z.object({ a: z.string().default(""), b: z.string().default("") }),
      hooks: {
        discover: (found) =>
          found.path === "one/index.html"
            ? { confidence: 0.6, config: { a: "low", b: "only" } }
            : found.path === "two/index.html"
              ? { confidence: 0.9, config: { a: "high" } }
              : null
      }
    });
    registerPlugin({
      id: "reader",
      label: "Reader",
      settings: z.object({}),
      hooks: {
        discover: () => ({ confidence: 0.9, config: {} }),
        importHints: (_claims, ctx) => {
          paths = ctx.paths;
          first = ctx.readPage("one/index.html");
          return { enabled: true };
        }
      }
    });
    const result = discoverPlugins({
      importer: "public",
      pages: [page("one/index.html", "1"), page("two/index.html", "2")]
    });
    expect(result.config.plugins.merge?.settings).toEqual({ a: "high", b: "only" });
    expect(paths).toEqual(["one/index.html", "two/index.html"]);
    expect(first).toContain("<body>1</body>");
  });
});

describe("re-imports", () => {
  it("leaves an entry a person set, still replaces regions, and refreshes import entries", () => {
    registerVideo();
    registerPlugin({
      id: "refresh",
      label: "Refresh",
      settings: z.object({ n: z.number().default(0) }),
      hooks: { discover: () => ({ confidence: 0.9, config: { n: 2 } }) }
    });
    const existing = parsePluginsFile(
      JSON.stringify({
        version: 1,
        plugins: {
          video: { enabled: true, settings: { providers: ["vimeo"] }, source: "manual" },
          refresh: { enabled: true, settings: { n: 1 }, source: "import" },
          untouched: { enabled: true, settings: { x: 1 } }
        }
      })
    );
    const result = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", frame("x"))],
      existing
    });
    expect(result.config.plugins.video?.settings).toEqual({ providers: ["vimeo"] });
    expect(result.config.plugins.refresh?.settings).toEqual({ n: 2 });
    expect(result.config.plugins.untouched).toEqual({ enabled: true, settings: { x: 1 } });
    expect(result.report.keptManual).toEqual(["video"]);
    expect(result.report.configured).toEqual(["refresh"]);
    expect(result.replaced.get("a/index.html")).toContain("<!--#embed");
  });

  it("adds to a person's entry only for a plugin whose hint merges, keeping who set it and whether it is on", () => {
    const list = z.object({ items: z.array(z.string()).default([]) });
    const found = () => ({ confidence: 0.9, config: { items: ["new"] } });
    registerPlugin({
      id: "keeper",
      label: "Keeper",
      settings: list,
      hooks: { discover: found, importHints: () => ({ settings: { items: ["new"] } }) }
    });
    registerPlugin({
      id: "adder",
      label: "Adder",
      settings: list,
      hooks: {
        discover: found,
        importHints: (_claims, ctx) => ({
          merge: true,
          settings: {
            items: [
              ...((ctx.existing?.items as string[]) ?? []),
              ctx.existingSource === "manual" ? "added" : "replaced"
            ]
          }
        })
      }
    });
    const existing = parsePluginsFile(
      JSON.stringify({
        version: 1,
        plugins: {
          keeper: { enabled: true, settings: { items: ["mine"] }, source: "manual" },
          adder: { enabled: false, settings: { items: ["mine"] }, source: "manual" }
        }
      })
    );
    const result = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", "x")],
      existing
    });
    expect(result.config.plugins.keeper).toEqual({
      enabled: true,
      settings: { items: ["mine"] },
      source: "manual"
    });
    expect(result.config.plugins.adder).toEqual({
      enabled: false,
      settings: { items: ["mine", "added"] },
      source: "manual"
    });
    expect(result.report.keptManual).toEqual(["keeper"]);
    expect(result.report.configured).toEqual(["adder"]);
  });

  it("does not replace content for a plugin a person turned off", () => {
    registerVideo();
    const existing = parsePluginsFile(
      JSON.stringify({
        version: 1,
        plugins: {
          video: { enabled: false, settings: { providers: ["youtube"] }, source: "manual" }
        }
      })
    );
    const original = page("a/index.html", frame("x"));
    const result = discoverPlugins({ importer: "public", pages: [original], existing });
    expect(result.config.plugins.video?.enabled).toBe(false);
    expect(result.report.keptManual).toEqual(["video"]);
    expect(result.replaced.has("a/index.html")).toBe(false);
  });

  it("names the plugins that are new, or have a new version, since the last run", () => {
    registerVideo();
    const first = discoverPlugins({ importer: "public", pages: [page("a/index.html", "x")] });
    expect(first.report.learned).toEqual(["video"]);
    registerVideo();
    registerPlugin({
      id: "newer",
      label: "Newer",
      settings: z.object({}),
      hooks: { discover: () => null }
    });
    const same: DiscoveryReport = first.report;
    const second = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", "x")],
      previous: same
    });
    expect(second.report.learned).toEqual(["newer"]);
    registerPlugin({
      id: "newer",
      label: "Newer",
      version: "2",
      settings: z.object({}),
      hooks: { discover: () => null }
    });
    const third = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", "x")],
      previous: second.report
    });
    expect(third.report.learned).toEqual(["newer"]);
  });

  it("can be limited to some plugins", () => {
    registerVideo({ id: "alpha" });
    registerVideo({ id: "beta" });
    const result = discoverPlugins({
      importer: "public",
      pages: [page("a/index.html", frame("x"))],
      only: ["beta"]
    });
    expect(Object.keys(result.report.plugins)).toEqual(["beta"]);
    expect(result.claims.every((claim) => claim.plugin === "beta")).toBe(true);
  });
});

describe("findRanges", () => {
  it("returns every match with its range and skips empty matches", () => {
    const found = findRanges("a-b-c", /-/);
    expect(found.map((item) => item.region)).toEqual([
      { kind: "range", start: 1, end: 2 },
      { kind: "range", start: 3, end: 4 }
    ]);
    expect(findRanges("abc", /x*/)).toEqual([]);
  });
});
