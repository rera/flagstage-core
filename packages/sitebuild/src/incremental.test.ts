import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { buildSite } from "./build";
import { SiteBuildError } from "./errors";
import { buildIncremental } from "./incremental";
import type { BuildIndex, BuildManifest } from "./types";

type Tree = Record<string, string>;
type State = { manifest: BuildManifest; index: BuildIndex };

const root = mkdtempSync(join(tmpdir(), "flagstage-incremental-"));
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

function ld(date: string, headline: string, section: string, tags: string[]): string {
  return `<script type="application/ld+json">${JSON.stringify({
    "@type": "Article",
    headline,
    datePublished: date,
    articleSection: section,
    keywords: tags
  })}</script>`;
}

function page(title: string, extra = "", active = "/"): string {
  return `<html><body><!--#include virtual="/_inc/header.html" active="${active}" --><main><h1>${title}</h1>${extra}</main><!--#include virtual="/_inc/footer.html" --></body></html>`;
}

function story(n: number, date: string, section: string, tags: string[], headline = `Story ${n}`) {
  return `<html><head>${ld(date, headline, section, tags)}</head><body><!--#include virtual="/_inc/header.html" active="/news" --><main><h1>${headline}</h1><p>Body ${n}</p></main><!--#include virtual="/_inc/footer.html" --></body></html>`;
}

const LISTINGS = JSON.stringify({
  pageSize: 3,
  groups: [
    {
      id: "news",
      match: "all",
      output: "/news/page/{n}.html",
      landing: "/news/index.html",
      title: "News"
    },
    {
      id: "sections",
      match: "section",
      output: "/sections/{section}/page/{n}.html",
      landing: "/sections/{section}/index.html",
      title: "{section}"
    }
  ]
});

function site(): Tree {
  const tree: Tree = {
    "_inc/header.html":
      '<header><!--#include virtual="/_inc/nav.html" --><a href="/news">News</a></header>',
    "_inc/nav.html": '<nav><a href="/">Home</a><a href="/about">About</a></nav>',
    "_inc/footer.html": "<footer>Footer</footer>",
    "_templates/listing.html":
      '<!--#include virtual="/_inc/header.html" active="{{path}}" --><h1>{{title}}</h1><ul><!--#listing item --><li><a href="{{url}}">{{headline}}</a> {{date}}</li><!--#listing /item --></ul><!--#listing prev --><a rel="prev" href="{{prev}}">Prev</a><!--#listing /prev --><!--#listing next --><a rel="next" href="{{next}}">Next</a><!--#listing /next -->',
    ".flagstage/listings.json": LISTINGS,
    ".flagstage/drift.json": "{}",
    "index.html": page("Home"),
    "about/index.html": page("About", "<p>About us</p>", "/about"),
    "contact/index.html": "<html><body><h1>Contact</h1></body></html>",
    "feed.xml": '<feed><!--#include virtual="/_inc/footer.html" --></feed>',
    "assets/a.css": "body{}",
    "assets/logo.png": "png"
  };
  const sections = ["Parks", "Trails", "Events"];
  for (let n = 1; n <= 8; n += 1) {
    const section = sections[n % sections.length] ?? "Parks";
    tree[`news/${n}/index.html`] = story(n, `2026-0${(n % 9) + 1}-1${n % 9}`, section, [
      `tag${n % 3}`
    ]);
  }
  return tree;
}

async function expectSame(before: Tree, after: Tree, previous: State): Promise<State> {
  const { result } = await incremental(before, after, previous);
  const whole = full(after);
  if (!result) return whole;
  expect(result.manifest.files).toEqual(whole.manifest.files);
  expect(result.index).toEqual(whole.index);
  for (const key of result.diff.changed) expect(result.outputs.has(key)).toBe(true);
  expect(result.outputs.size).toBe(result.diff.changed.length);
  return { manifest: result.manifest, index: result.index };
}

describe("incremental build", () => {
  const edits: Array<[string, (tree: Tree) => void]> = [
    [
      "a page that is not an article",
      (t) => (t["about/index.html"] = page("About", "<p>New</p>", "/about"))
    ],
    [
      "a page with no includes",
      (t) => (t["contact/index.html"] = "<html><body><h1>Contact us</h1></body></html>")
    ],
    ["an asset", (t) => (t["assets/a.css"] = "body{color:red}")],
    [
      "an article headline",
      (t) => (t["news/3/index.html"] = story(3, "2026-04-13", "Parks", ["tag0"], "Renamed story"))
    ],
    [
      "a new, newest article",
      (t) => (t["news/9/index.html"] = story(9, "2026-12-30", "Parks", ["tag1"]))
    ],
    [
      "an article that moves section",
      (t) => (t["news/2/index.html"] = story(2, "2026-03-12", "Trails", ["tag2"]))
    ],
    ["an article removed", (t) => delete t["news/1/index.html"]],
    ["the footer", (t) => (t["_inc/footer.html"] = "<footer>New footer</footer>")],
    ["a nested fragment", (t) => (t["_inc/nav.html"] = '<nav><a href="/">Home</a></nav>')],
    ["the header", (t) => (t["_inc/header.html"] = "<header>Plain header</header>")],
    [
      "a new fragment used by a changed page",
      (t) => {
        t["_inc/banner.html"] = "<aside>Banner</aside>";
        t["about/index.html"] = `<!--#include virtual="/_inc/banner.html" -->${page("About")}`;
      }
    ],
    [
      "the listing template",
      (t) =>
        (t["_templates/listing.html"] =
          "<h1>{{title}}</h1><!--#listing item --><p>{{headline}}</p><!--#listing /item -->")
    ],
    [
      "a template with no item marker, so the default is used",
      (t) => (t["_templates/listing.html"] = "<p>none</p>")
    ],
    [
      "the page size",
      (t) => (t[".flagstage/listings.json"] = LISTINGS.replace('"pageSize":3', '"pageSize":2'))
    ],
    [
      "a group removed",
      (t) =>
        (t[".flagstage/listings.json"] = JSON.stringify({
          pageSize: 3,
          groups: [JSON.parse(LISTINGS).groups[0]]
        }))
    ],
    [
      "a page at a key a listing claims",
      (t) => (t["news/index.html"] = page("Crawled news landing"))
    ],
    ["the listings config removed", (t) => delete t[".flagstage/listings.json"]],
    [
      "a page that drops its includes",
      (t) => (t["index.html"] = "<html><body><h1>Home</h1></body></html>")
    ],
    [
      "a page renamed",
      (t) => {
        t["visit/index.html"] = t["contact/index.html"] ?? "";
        delete t["contact/index.html"];
      }
    ],
    ["a private file", (t) => (t[".flagstage/drift.json"] = '{"includes":[]}')]
  ];

  for (const [name, edit] of edits) {
    it(`matches a full build: ${name}`, async () => {
      const before = site();
      const after = { ...before };
      edit(after);
      const previous = full(before);
      const next = await expectSame(before, after, previous);
      expect(next.manifest.files).toEqual(full(after).manifest.files);
    });
  }

  it("matches a full build after each of a long run of edits", async () => {
    let tree = site();
    let state = full(tree);
    for (const [, edit] of edits) {
      const next = { ...tree };
      edit(next);
      if (!next[".flagstage/listings.json"]) next[".flagstage/listings.json"] = LISTINGS;
      state = await expectSame(tree, next, state);
      tree = next;
    }
  });

  it("matches a full build over random edits", async () => {
    let seed = 20261128;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)] as T;
    let tree = site();
    let state = full(tree);
    const sections = ["Parks", "Trails", "Events", "Notes"];
    for (let step = 0; step < 60; step += 1) {
      const next = { ...tree };
      const stories = Object.keys(next).filter(
        (key) => key.startsWith("news/") && key.endsWith("/index.html") && key !== "news/index.html"
      );
      const action = Math.floor(random() * 8);
      if (action === 0) {
        const n = 20 + step;
        next[`news/${n}/index.html`] = story(
          n,
          `2026-${String(1 + Math.floor(random() * 12)).padStart(2, "0")}-${String(1 + Math.floor(random() * 28)).padStart(2, "0")}`,
          pick(sections),
          [`tag${Math.floor(random() * 4)}`]
        );
      } else if (action === 1 && stories.length > 2) {
        delete next[pick(stories)];
      } else if (action === 2 && stories.length > 0) {
        const key = pick(stories);
        const n = Number(key.split("/")[1]);
        next[key] = story(n, "2026-06-15", pick(sections), ["tag9"], `Edited ${step}`);
      } else if (action === 3) {
        next["_inc/footer.html"] = `<footer>Footer ${step}</footer>`;
      } else if (action === 4) {
        next["_inc/nav.html"] = `<nav><a href="/">Home ${step}</a></nav>`;
      } else if (action === 5) {
        next["about/index.html"] = page(`About ${step}`, `<p>${step}</p>`, "/about");
      } else if (action === 6) {
        next[".flagstage/listings.json"] = LISTINGS.replace(
          '"pageSize":3',
          `"pageSize":${2 + Math.floor(random() * 3)}`
        );
      } else {
        next[`misc/${step}/index.html`] = page(`Misc ${step}`);
      }
      state = await expectSame(tree, next, state);
      tree = next;
    }
  });

  it("reads only the files a change reaches", async () => {
    const before = site();
    const after = {
      ...before,
      "contact/index.html": "<html><body><h1>Contact us</h1></body></html>"
    };
    const { result, reads } = await incremental(before, after, full(before));
    expect(result?.diff.changed).toEqual(["contact/index.html"]);
    expect(result?.diff.unchanged.length).toBe(Object.keys(full(before).manifest.files).length - 1);
    expect(reads.sort()).toEqual(
      [".flagstage/listings.json", "_templates/listing.html", "contact/index.html"]
        .sort()
        .concat(reads.filter((path) => path.startsWith("_inc/")))
        .sort()
    );
    expect(reads.filter((path) => path.startsWith("news/"))).toEqual([]);
    expect(reads.filter((path) => path === "index.html" || path === "about/index.html")).toEqual(
      []
    );
  });

  it("restitches the pages that name a changed fragment, and no others", async () => {
    const before = site();
    const after = { ...before, "_inc/footer.html": "<footer>Changed</footer>" };
    const { result, reads } = await incremental(before, after, full(before));
    const stitched = Object.keys(before).filter(
      (path) => before[path]?.includes("footer.html") && !path.startsWith("_")
    );
    for (const path of stitched) expect(result?.diff.changed).toContain(path);
    expect(result?.diff.unchanged).toContain("contact/index.html");
    expect(reads).not.toContain("contact/index.html");
    expect(reads).not.toContain("assets/a.css");
  });

  it("asks for a full build when listings are switched on", async () => {
    const before = site();
    delete before[".flagstage/listings.json"];
    const previous = full(before);
    expect(previous.index.articles).toBeUndefined();
    const after = { ...before, ".flagstage/listings.json": LISTINGS };
    const { result } = await incremental(before, after, previous);
    expect(result).toBeNull();
  });

  it("fails as a full build does when a changed page names a missing fragment", async () => {
    const before = site();
    const after = {
      ...before,
      "about/index.html": '<!--#include virtual="/_inc/missing.html" -->'
    };
    await expect(incremental(before, after, full(before))).rejects.toMatchObject({
      code: "missing-include"
    });
    expect(() => full(after)).toThrow(SiteBuildError);
  });

  it("fails when a removed fragment is still named by a page", async () => {
    const before = site();
    const after = { ...before };
    delete after["_inc/footer.html"];
    await expect(incremental(before, after, full(before))).rejects.toMatchObject({
      code: "missing-include"
    });
  });
});
