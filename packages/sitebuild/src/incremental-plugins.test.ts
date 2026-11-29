import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { registerPlugin, unregisterPlugin, z } from "@flagstage/plugins";
import { afterAll, describe, expect, it } from "vitest";

import { buildSite } from "./build";
import { SiteBuildError } from "./errors";
import { buildIncremental } from "./incremental";
import type { BuildIndex, BuildManifest } from "./types";

type Tree = Record<string, string>;
type State = { manifest: BuildManifest; index: BuildIndex };

const root = mkdtempSync(join(tmpdir(), "flagstage-incremental-plugins-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let runs = 0;

function full(tree: Tree): State {
  runs += 1;
  const dir = join(root, `run-${runs}`);
  for (const [path, body] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, "src", path)), { recursive: true });
    writeFileSync(join(dir, "src", path), body);
  }
  mkdirSync(join(dir, "src"), { recursive: true });
  const built = buildSite({ sourceDir: join(dir, "src"), outputDir: join(dir, "out") });
  return { manifest: built.manifest, index: built.index };
}

async function incremental(before: Tree, after: Tree, previous: State) {
  const changed = Object.keys(after).filter((path) => before[path] !== after[path]);
  const removed = Object.keys(before).filter((path) => !(path in after));
  const reads: string[] = [];
  const result = await buildIncremental({
    previous,
    changed,
    removed,
    paths: new Set(Object.keys(after)),
    read: async (path) => {
      reads.push(path);
      const body = after[path];
      return body === undefined ? null : Buffer.from(body);
    }
  });
  return { result, reads };
}

function story(n: number, date: string, section: string, headline = `Story ${n}`): string {
  const ld = JSON.stringify({
    "@type": "Article",
    headline,
    datePublished: date,
    articleSection: section
  });
  return `<html><head><script type="application/ld+json">${ld}</script></head><body><!--#include virtual="/_inc/header.html" active="/news" --><main><h1>${headline}</h1><p>Body ${n}</p></main></body></html>`;
}

function day(n: number): string {
  return new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10);
}

const STORIES = 23;

function site(numbering: "fresh" | "stable"): Tree {
  const tree: Tree = {
    "_inc/header.html": '<header><a href="/news">News</a></header>',
    "_templates/listing.html":
      '<!--#include virtual="/_inc/header.html" active="{{path}}" --><h1>{{title}}</h1><ul><!--#listing item --><li><a href="{{url}}">{{headline}}</a></li><!--#listing /item --></ul><!--#listing pager -->',
    ".flagstage/plugins.json": JSON.stringify({
      version: 1,
      plugins: {
        pagination: {
          enabled: true,
          settings: {
            pageSize: 5,
            numbering,
            groups: [
              { id: "news", title: "News", match: "all", base: "/news" },
              { id: "section", title: "{section}", match: "section", base: "/sections/{section}" }
            ]
          }
        }
      }
    }),
    "index.html": "<html><body><h1>Home</h1></body></html>",
    "about/index.html": "<html><body><h1>About</h1></body></html>"
  };
  for (let n = 1; n <= STORIES; n += 1) {
    tree[`stories/${n}/index.html`] = story(n, day(n), n % 2 ? "Parks" : "Trails");
  }
  return tree;
}

async function expectSame(before: Tree, after: Tree, previous: State) {
  const { result, reads } = await incremental(before, after, previous);
  const whole = full(after);
  if (!result) return { state: whole, result, reads };
  expect(result.manifest.files).toEqual(whole.manifest.files);
  expect(result.index).toEqual(whole.index);
  expect(result.outputs.size).toBe(result.diff.changed.length);
  return { state: { manifest: result.manifest, index: result.index }, result, reads };
}

describe.each(["fresh", "stable"] as const)(
  "incremental build with Pagination (%s)",
  (numbering) => {
    const edits: Array<[string, (tree: Tree) => void]> = [
      [
        "an article headline",
        (t) => (t["stories/7/index.html"] = story(7, day(7), "Parks", "Renamed"))
      ],
      ["a new, newest article", (t) => (t["stories/24/index.html"] = story(24, day(24), "Parks"))],
      [
        "an older article added",
        (t) => (t["stories/0/index.html"] = story(0, "2025-06-01", "Parks"))
      ],
      [
        "an article that moves section",
        (t) => (t["stories/4/index.html"] = story(4, day(4), "Parks"))
      ],
      ["an article removed", (t) => delete t["stories/10/index.html"]],
      [
        "a page that is not dated",
        (t) => (t["about/index.html"] = "<html><body><h1>About us</h1></body></html>")
      ],
      [
        "the header",
        (t) => (t["_inc/header.html"] = '<header><a href="/news">Latest</a></header>')
      ],
      [
        "the listing template",
        (t) =>
          (t["_templates/listing.html"] =
            "<h1>{{title}}</h1><!--#listing item --><p>{{headline}}</p><!--#listing /item --><!--#listing pager -->")
      ],
      [
        "the listing template removed, so the default is used",
        (t) => delete t["_templates/listing.html"]
      ]
    ];

    it.each(edits)("matches a full build after %s", async (_name, edit) => {
      const before = site(numbering);
      const previous = full(before);
      const after = { ...before };
      edit(after);
      const { result } = await expectSame(before, after, previous);
      expect(result).not.toBeNull();
    });

    it("goes through a series of edits and still matches a full build", async () => {
      let tree = site(numbering);
      let state = full(tree);
      for (const [, edit] of edits.slice(0, 5)) {
        const next = { ...tree };
        edit(next);
        state = (await expectSame(tree, next, state)).state;
        tree = next;
      }
    });

    it("falls back to a full build when the plugin config changes", async () => {
      const before = site(numbering);
      const previous = full(before);
      const after = {
        ...before,
        ".flagstage/plugins.json": before[".flagstage/plugins.json"]!.replace(
          '"pageSize":5',
          '"pageSize":4'
        )
      };
      expect((await incremental(before, after, previous)).result).toBeNull();
    });

    it("falls back to a full build when plugins were turned off", async () => {
      const before = site(numbering);
      const previous = full(before);
      const after = { ...before };
      delete after[".flagstage/plugins.json"];
      expect((await incremental(before, after, previous)).result).toBeNull();
    });
  }
);

describe("an edit rebuilds a bounded set of listing pages", () => {
  const BIG = 400;

  function bigSite(): Tree {
    const tree = site("stable");
    tree[".flagstage/plugins.json"] = JSON.stringify({
      version: 1,
      plugins: {
        pagination: {
          enabled: true,
          settings: {
            pageSize: 10,
            numbering: "stable",
            groups: [{ id: "news", title: "News", match: "all", base: "/news" }]
          }
        }
      }
    });
    for (let n = 1; n <= BIG; n += 1) {
      tree[`stories/${n}/index.html`] = story(n, day(n), "Parks");
    }
    return tree;
  }

  it("changes the item's page and nothing else, and reads only what it needs", async () => {
    const before = bigSite();
    const previous = full(before);
    const after = { ...before, "stories/120/index.html": story(120, day(120), "Parks", "Renamed") };
    const { result, reads } = await expectSame(before, after, previous);
    expect(result).not.toBeNull();
    const total = Object.keys(after).length;
    expect(total).toBeGreaterThan(400);
    expect([...result!.diff.changed].sort()).toEqual([
      "news/page/12/index.html",
      "stories/120/index.html"
    ]);
    expect(result!.diff.removed).toEqual([]);
    expect(reads.sort()).toEqual(
      [
        "_inc/header.html",
        "_templates/listing.html",
        ".flagstage/plugins.json",
        "stories/120/index.html"
      ].sort()
    );
  });

  it("changes the item's page and the landing when the newest article is edited", async () => {
    const before = bigSite();
    const previous = full(before);
    const after = {
      ...before,
      [`stories/${BIG}/index.html`]: story(BIG, day(BIG), "Parks", "Renamed newest")
    };
    const { result } = await expectSame(before, after, previous);
    expect([...result!.diff.changed].sort()).toEqual([
      `news/index.html`,
      `news/page/${BIG / 10}/index.html`,
      `stories/${BIG}/index.html`
    ]);
  });
});

describe("incremental build with a plugin that replaces a page and reads files", () => {
  const id = "incremental-reader";

  function register(): void {
    registerPlugin({
      id,
      label: "Reader",
      version: "1",
      settings: z.object({}),
      hooks: {
        index: ({ html }) => ({ words: html.split(/\s+/).length }),
        transform: (html) => html.replace("</body>", "<!-- seen --></body>"),
        generate: ({ index, readFile }) => [
          {
            path: "summary.html",
            replaces: true,
            body: `<!--#include virtual="/_inc/header.html" --><p>${readFile("data/note.txt") ?? "none"} ${index.pages.length}</p>`
          }
        ]
      }
    });
  }

  function tree(): Tree {
    return {
      "_inc/header.html": "<header>Head</header>",
      "data/note.txt": "note one",
      ".flagstage/plugins.json": JSON.stringify({
        version: 1,
        plugins: { [id]: { enabled: true } }
      }),
      "index.html": "<html><body><h1>Home</h1></body></html>",
      "summary.html": "<html><body>crawled summary</body></html>",
      "a/index.html": "<html><body><h1>A</h1></body></html>"
    };
  }

  it("fetches the files a generate hook reads, and matches a full build", async () => {
    register();
    try {
      const before = tree();
      const previous = full(before);
      const edits: Array<(t: Tree) => void> = [
        (t) => (t["data/note.txt"] = "note two"),
        (t) => (t["_inc/header.html"] = "<header>Other</header>"),
        (t) => (t["a/index.html"] = "<html><body><h1>A changed</h1></body></html>"),
        (t) => (t["b/index.html"] = "<html><body><h1>B</h1></body></html>"),
        (t) => delete t["a/index.html"]
      ];
      for (const edit of edits) {
        const after = { ...before };
        edit(after);
        const { result } = await expectSame(before, after, previous);
        expect(result).not.toBeNull();
      }
      const { result, reads } = await incremental(
        before,
        { ...before, "data/note.txt": "x" },
        previous
      );
      expect(reads).toContain("data/note.txt");
      expect(reads).not.toContain("a/index.html");
      expect(result?.outputs.get("summary.html")?.toString()).toContain("<p>x 3</p>");
    } finally {
      unregisterPlugin(id);
    }
  });

  it("serves the crawled page again when the plugin stops replacing it", async () => {
    register();
    try {
      const before = tree();
      const previous = full(before);
      registerPlugin({
        id,
        label: "Reader",
        version: "1",
        settings: z.object({}),
        hooks: {
          index: ({ html }) => ({ words: html.split(/\s+/).length }),
          transform: (html) => html.replace("</body>", "<!-- seen --></body>"),
          generate: () => []
        }
      });
      const { result } = await incremental(before, before, previous);
      expect(result).not.toBeNull();
      expect(result!.outputs.get("summary.html")?.toString()).toBe(
        '<html><body>crawled summary<!-- seen --><script src="/_flagstage/alerts.js" defer></script>\n</body></html>'
      );
    } finally {
      unregisterPlugin(id);
    }
  });

  it("refuses a generated file over a page the plugin may not replace", async () => {
    const hooks = (generated: boolean) => ({
      generate: () => (generated ? [{ path: "index.html", body: "<p>generated</p>" }] : [])
    });
    registerPlugin({
      id,
      label: "Reader",
      version: "1",
      settings: z.object({}),
      hooks: hooks(false)
    });
    try {
      const before = tree();
      const previous = full(before);
      registerPlugin({
        id,
        label: "Reader",
        version: "1",
        settings: z.object({}),
        hooks: hooks(true)
      });
      await expect(incremental(before, before, previous)).rejects.toThrow(SiteBuildError);
    } finally {
      unregisterPlugin(id);
    }
  });
});
