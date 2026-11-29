import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { buildSite } from "./build";
import { buildIncremental } from "./incremental";
import type { BuildIndex, BuildManifest } from "./types";

type Tree = Record<string, string>;
type State = { manifest: BuildManifest; index: BuildIndex; out: string };

const root = mkdtempSync(join(tmpdir(), "flagstage-collections-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let runs = 0;

function full(tree: Tree): State {
  runs += 1;
  const dir = join(root, `run-${runs}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  for (const [path, body] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, "src", path)), { recursive: true });
    writeFileSync(join(dir, "src", path), body);
  }
  const built = buildSite({ sourceDir: join(dir, "src"), outputDir: join(dir, "out") });
  return { manifest: built.manifest, index: built.index, out: join(dir, "out") };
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

function story(n: number, headline = `Story ${n}`, section = "News", body = `Body ${n}`): string {
  const ld = JSON.stringify({
    "@type": "NewsArticle",
    headline,
    datePublished: `2026-02-${String(n).padStart(2, "0")}`,
    articleSection: section,
    author: n % 2 ? "Ada" : "Bo"
  });
  return `<html><head><script type="application/ld+json">${ld}</script></head><body><!--#include virtual="/_inc/header.html" --><h1>${headline}</h1><p>${body}</p></body></html>`;
}

const HUB = `<html><head><title>Home</title></head><body><!--#include virtual="/_inc/header.html" -->
<section id="latest"><!--#collection name="latest" -->
<li>{{position}}. <a href="{{url}}">{{title}}</a> by {{author}}</li>
<!--#collection /--></section>
<section id="tips"><!--#collection name="tips" /--></section>
</body></html>`;

const CONFIG = JSON.stringify({
  version: 1,
  collections: {
    latest: { where: "type=article", limit: 3 },
    tips: { where: "category=tips", template: "_templates/card.html", limit: 2 }
  }
});

function site(): Tree {
  const tree: Tree = {
    "_inc/header.html": "<header>Header</header>",
    "_templates/card.html": '<article><a href="{{url}}">{{title}}</a></article>\n',
    ".flagstage/collections.json": CONFIG,
    "index.html": HUB,
    "about/index.html": "<html><body><h1>About</h1></body></html>",
    "assets/a.css": "body{}"
  };
  for (let n = 1; n <= 6; n += 1) {
    tree[`news/${n}/index.html`] = story(n, undefined, n > 4 ? "Tips" : "News");
  }
  return tree;
}

const read = (state: State, path: string) => readFileSync(join(state.out, path), "utf8");

describe("collection blocks in a build", () => {
  it("renders two blocks with different filters and templates, after includes are stitched", () => {
    const state = full(site());
    const home = read(state, "index.html");
    expect(home).toContain("<header>Header</header>");
    expect(home).toContain(
      '<li>1. <a href="/news/6/">Story 6</a> by Bo</li>\n<li>2. <a href="/news/5/">Story 5</a> by Ada</li>\n<li>3. <a href="/news/4/">Story 4</a> by Bo</li>'
    );
    expect(home).toContain(
      '<section id="tips"><article><a href="/news/6/">Story 6</a></article>\n<article><a href="/news/5/">Story 5</a></article>\n</section>'
    );
    expect(home).not.toContain("<!--#collection");
    expect(state.manifest.files["index.html"]).toBeTruthy();
  });

  it("keeps the content index and the pages that have blocks in the build index", () => {
    const { index } = full(site());
    expect(index.collectionPages).toEqual(["index.html"]);
    expect(index.plugins?.pages?.map((record) => record.path)).toEqual([
      "about/index.html",
      "index.html",
      "news/1/index.html",
      "news/2/index.html",
      "news/3/index.html",
      "news/4/index.html",
      "news/5/index.html",
      "news/6/index.html"
    ]);
    expect(
      index.plugins?.pages?.find((record) => record.path === "news/5/index.html")
    ).toMatchObject({
      type: "article",
      title: "Story 5",
      author: "Ada",
      date: "2026-02-05",
      taxonomy: { category: ["Tips"] }
    });
  });

  it("builds a site with no collections file exactly as before, with no index", () => {
    const tree = site();
    delete tree[".flagstage/collections.json"];
    const { index } = full({ ...tree, "index.html": "<html><body>Home</body></html>" });
    expect(index.plugins?.pages).toBeUndefined();
    expect(index.collectionPages).toBeUndefined();
  });

  it("reports a bad block as a build error that names the page", () => {
    const tree = { ...site(), "index.html": '<body><!--#collection name="ghost" /--></body>' };
    expect(() => full(tree)).toThrow(/Collection "ghost" is not in .*\(in index\.html\)/);
    try {
      full(tree);
    } catch (error) {
      expect(error).toMatchObject({ code: "bad-collections" });
    }
  });
});

describe("incremental build with collections", () => {
  const edits: Array<[string, (tree: Tree) => void]> = [
    [
      "a story's headline, which moves a list",
      (t) => (t["news/3/index.html"] = story(3, "Renamed"))
    ],
    [
      "a story that only changes its text",
      (t) => (t["news/2/index.html"] = story(2, undefined, "News", "New text"))
    ],
    ["a new, newest story", (t) => (t["news/9/index.html"] = story(9))],
    ["a story that moves category", (t) => (t["news/1/index.html"] = story(1, undefined, "Tips"))],
    ["a story removed", (t) => delete t["news/6/index.html"]],
    ["the hub", (t) => (t["index.html"] = HUB.replace("Home", "Welcome"))],
    [
      "a block removed from the hub",
      (t) => (t["index.html"] = "<html><body><h1>Plain home</h1></body></html>")
    ],
    [
      "a block added to another page",
      (t) =>
        (t["about/index.html"] =
          '<html><body><!--#collection where="type=article" limit="1" --><b>{{title}}</b><!--#collection /--></body></html>')
    ],
    [
      "the collections file",
      (t) => (t[".flagstage/collections.json"] = CONFIG.replace('"limit":3', '"limit":2'))
    ],
    [
      "a card template",
      (t) => (t["_templates/card.html"] = '<p class="card">{{title}} {{date}}</p>\n')
    ],
    ["a shared fragment", (t) => (t["_inc/header.html"] = "<header>New</header>")],
    ["an asset", (t) => (t["assets/a.css"] = "body{color:red}")],
    [
      "a page renamed",
      (t) => {
        t["visit/index.html"] = t["about/index.html"] ?? "";
        delete t["about/index.html"];
      }
    ],
    [
      "the hub moved",
      (t) => {
        t["start/index.html"] = t["index.html"] ?? "";
        delete t["index.html"];
      }
    ]
  ];

  for (const [name, edit] of edits) {
    it(`matches a full build: ${name}`, async () => {
      const before = site();
      const after = { ...before };
      edit(after);
      const previous = full(before);
      const { result } = await incremental(before, after, previous);
      expect(result).not.toBeNull();
      const whole = full(after);
      expect(result?.manifest.files).toEqual(whole.manifest.files);
      expect(result?.index).toEqual(whole.index);
      for (const key of result?.diff.changed ?? []) {
        expect(result?.outputs.get(key)?.toString("utf8")).toBe(read(whole, key));
      }
    });
  }

  it("matches a full build after each of a run of edits", async () => {
    let tree = site();
    let state = full(tree);
    for (const [, edit] of edits.slice(0, 11)) {
      const next = { ...tree };
      edit(next);
      const { result } = await incremental(tree, next, state);
      const whole = full(next);
      expect(result?.manifest.files).toEqual(whole.manifest.files);
      expect(result?.index).toEqual(whole.index);
      state = {
        ...whole,
        manifest: result?.manifest ?? whole.manifest,
        index: result?.index ?? whole.index
      };
      tree = next;
    }
  });

  it("replaces only the record of the page that changed, and leaves the hub alone for an edit its lists do not show", async () => {
    const before = site();
    const previous = full(before);
    const after = { ...before, "news/2/index.html": story(2, undefined, "News", "New text") };
    const { result, reads } = await incremental(before, after, previous);
    expect(result?.diff.changed).toEqual(["news/2/index.html"]);
    expect(reads).not.toContain("index.html");
    expect(reads).not.toContain("news/3/index.html");
    const records = result?.index.plugins?.pages ?? [];
    expect(records).toHaveLength(previous.index.plugins?.pages?.length ?? 0);
    expect(
      records.filter(
        (record) =>
          JSON.stringify(record) !==
          JSON.stringify(previous.index.plugins?.pages?.find((old) => old.path === record.path))
      )
    ).toEqual([]);
  });

  it("renders the hub again when a record it lists changes, and reads no other story", async () => {
    const before = site();
    const previous = full(before);
    const after = { ...before, "news/6/index.html": story(6, "Story six, retitled", "Tips") };
    const { result, reads } = await incremental(before, after, previous);
    expect([...(result?.diff.changed ?? [])].sort()).toEqual(["index.html", "news/6/index.html"]);
    expect(result?.outputs.get("index.html")?.toString("utf8")).toContain("Story six, retitled");
    expect(reads.filter((path) => path.startsWith("news/"))).toEqual(["news/6/index.html"]);
    const changedRecords = (result?.index.plugins?.pages ?? []).filter(
      (record) =>
        JSON.stringify(record) !==
        JSON.stringify(previous.index.plugins?.pages?.find((old) => old.path === record.path))
    );
    expect(changedRecords.map((record) => record.path)).toEqual(["news/6/index.html"]);
  });

  it("asks for a full build when collections are switched on or off", async () => {
    const withIt = site();
    const without = { ...withIt };
    delete without[".flagstage/collections.json"];
    const off = await incremental(without, withIt, full(without));
    expect(off.result).toBeNull();
    const on = await incremental(withIt, without, full(withIt));
    expect(on.result).toBeNull();
  });

  it("fails as a full build does for a block that cannot render", async () => {
    const before = site();
    const after = { ...before, "about/index.html": '<!--#collection name="ghost" /-->' };
    await expect(incremental(before, after, full(before))).rejects.toMatchObject({
      message: expect.stringContaining('Collection "ghost"')
    });
  });
});
