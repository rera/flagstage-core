import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildSite } from "./index";
import { buildIncremental } from "./incremental";
import type { BuildIndex, BuildManifest } from "./types";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "sitebuild-feeds-"));
  roots.push(root);
  const src = join(root, "src");
  mkdirSync(src);
  return { src, out: join(root, "out") };
}

function write(root: string, rel: string, body: string) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
}

function story(id: string, day: number, title = `Story ${id}`) {
  const ld = {
    "@type": "NewsArticle",
    headline: title,
    datePublished: `2024-01-${String(day).padStart(2, "0")}`
  };
  return `<!doctype html><html><head><title>${title}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><!--#include virtual="/_inc/header.html" --><h1>${title}</h1></body></html>`;
}

function site(src: string) {
  write(
    src,
    ".flagstage/plugins.json",
    JSON.stringify({
      version: 1,
      plugins: {
        feeds: {
          enabled: true,
          settings: { alerts: [{ id: "a", message: "Hello" }] },
          source: "manual"
        }
      }
    })
  );
  write(src, "_inc/header.html", '<header><nav><a href="/news">News</a></nav></header>');
  write(src, "_inc/footer.html", "<footer>Footer text</footer>");
  write(src, "index.html", story("home", 1, "Home"));
  for (const [id, day] of [
    ["01", 1],
    ["02", 2],
    ["03", 3]
  ] as const) {
    write(src, `stories/${id}/index.html`, story(id, day));
  }
  write(src, "_templates/article.html", story("template", 9, "Template"));
  write(src, ".flagstage/notes.html", story("notes", 9, "Notes"));
}

const feedFiles = (keys: string[]) => keys.filter((key) => key.startsWith("_content/")).sort();

describe("feeds in a site build", () => {
  it("writes the feeds beside the pages, and never lists a private page", () => {
    const { src, out } = workspace();
    site(src);
    const built = buildSite({ sourceDir: src, outputDir: out });
    expect(feedFiles(Object.keys(built.manifest.files))).toEqual([
      "_content/chrome.json",
      "_content/index.json",
      "_content/pages.json",
      "_content/pages/index.json",
      "_content/schema/chrome.schema.json",
      "_content/schema/entry.schema.json",
      "_content/schema/list.schema.json",
      "_content/schema/types.schema.json",
      "_content/stories.json",
      "_content/stories/01.json",
      "_content/stories/02.json",
      "_content/stories/03.json"
    ]);
    const chrome = JSON.parse(readFileSync(join(out, "_content/chrome.json"), "utf8")) as {
      navigation: unknown;
      footer: { text: string[] };
    };
    expect(chrome.navigation).toEqual([{ label: "News", href: "/news" }]);
    expect(chrome.footer.text).toEqual(["Footer text"]);
    const list = readFileSync(join(out, "_content/stories.json"), "utf8");
    expect(list).not.toContain("Template");
    expect(list).not.toContain("Notes");
  });

  it("builds the feeds of a site with the plugin off exactly as before", () => {
    const { src, out } = workspace();
    site(src);
    write(src, ".flagstage/plugins.json", JSON.stringify({ version: 1, plugins: {} }));
    const built = buildSite({ sourceDir: src, outputDir: out });
    expect(feedFiles(Object.keys(built.manifest.files))).toEqual([]);
  });

  it("changes one entry's feed, and the list it is on, when one story is edited", () => {
    const { src, out } = workspace();
    site(src);
    const first = buildSite({ sourceDir: src, outputDir: out });
    write(src, "stories/02/index.html", story("02", 2, "Story 02, revised"));
    const second = buildSite({ sourceDir: src, outputDir: out, previous: first.manifest });
    expect(feedFiles(second.diff.changed)).toEqual([
      "_content/stories.json",
      "_content/stories/02.json"
    ]);
    expect(feedFiles(second.diff.removed)).toEqual([]);
    expect(feedFiles(second.diff.unchanged)).toContain("_content/chrome.json");
    expect(feedFiles(second.diff.unchanged)).toContain("_content/stories/01.json");
    expect(feedFiles(second.diff.unchanged)).toContain("_content/stories/03.json");
  });

  it("changes only chrome.json when a navigation item is edited", () => {
    const { src, out } = workspace();
    site(src);
    const first = buildSite({ sourceDir: src, outputDir: out });
    write(src, "_inc/header.html", '<header><nav><a href="/news">Latest news</a></nav></header>');
    const second = buildSite({ sourceDir: src, outputDir: out, previous: first.manifest });
    expect(feedFiles(second.diff.changed)).toEqual(["_content/chrome.json"]);
  });

  it("adds a feed for a new page and removes it with the page", () => {
    const { src, out } = workspace();
    site(src);
    const first = buildSite({ sourceDir: src, outputDir: out });
    write(src, "stories/04/index.html", story("04", 4));
    const added = buildSite({ sourceDir: src, outputDir: out, previous: first.manifest });
    expect(feedFiles(added.diff.changed)).toEqual([
      "_content/index.json",
      "_content/stories.json",
      "_content/stories/04.json"
    ]);
    rmSync(join(src, "stories/04"), { recursive: true });
    const removed = buildSite({ sourceDir: src, outputDir: out, previous: added.manifest });
    expect(feedFiles(removed.diff.removed)).toEqual(["_content/stories/04.json"]);
  });
});

describe("feeds and live feed in an incremental build", () => {
  type Tree = Record<string, string>;
  type State = { manifest: BuildManifest; index: BuildIndex };

  function post(n: number, minute: number, title = `Update ${n}`) {
    const ld = {
      "@type": "NewsArticle",
      headline: title,
      datePublished: `2024-02-01T10:${String(minute).padStart(2, "0")}:00Z`
    };
    return `<!doctype html><html><head><title>${title}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><!--#include virtual="/_inc/header.html" --><article><h1>${title}</h1><p>Post ${n}</p></article></body></html>`;
  }

  function tree(): Tree {
    const files: Tree = {
      ".flagstage/plugins.json": JSON.stringify({
        version: 1,
        plugins: {
          feeds: { enabled: true, settings: {}, source: "manual" },
          live: {
            enabled: true,
            settings: { collections: [{ id: "final", pageSize: 2 }] },
            source: "manual"
          }
        }
      }),
      "_inc/header.html": '<header><nav><a href="/news">News</a></nav></header>',
      "_inc/footer.html": "<footer>Footer text</footer>",
      "index.html": story("home", 1, "Home")
    };
    for (const [id, day] of [
      ["01", 1],
      ["02", 2],
      ["03", 3]
    ] as const) {
      files[`stories/${id}/index.html`] = story(id, day);
    }
    for (let n = 1; n <= 5; n += 1) files[`live/final/${n}/index.html`] = post(n, n);
    return files;
  }

  function full(files: Tree): State {
    const { src, out } = workspace();
    for (const [path, body] of Object.entries(files)) write(src, path, body);
    const built = buildSite({ sourceDir: src, outputDir: out });
    return { manifest: built.manifest, index: built.index };
  }

  async function incremental(before: Tree, after: Tree, previous: State) {
    return buildIncremental({
      previous,
      changed: Object.keys(after).filter((path) => before[path] !== after[path]),
      removed: Object.keys(before).filter((path) => !(path in after)),
      paths: new Set(Object.keys(after)),
      read: async (path) => (after[path] === undefined ? null : Buffer.from(after[path]))
    });
  }

  const edits: Array<[string, (files: Tree) => void]> = [
    ["a story headline", (t) => (t["stories/02/index.html"] = story("02", 2, "Story 02, revised"))],
    ["a new story", (t) => (t["stories/04/index.html"] = story("04", 4))],
    ["a story removed", (t) => delete t["stories/03/index.html"]],
    [
      "a navigation item",
      (t) => (t["_inc/header.html"] = '<header><nav><a href="/news">Latest news</a></nav></header>')
    ],
    ["the footer", (t) => (t["_inc/footer.html"] = "<footer>Other footer</footer>")],
    ["a new live post", (t) => (t["live/final/6/index.html"] = post(6, 6))],
    ["an older live post edited", (t) => (t["live/final/2/index.html"] = post(2, 2, "Corrected"))],
    ["a live post removed", (t) => delete t["live/final/4/index.html"]]
  ];

  it.each(edits)("matches a full build after %s", async (_name, edit) => {
    const before = tree();
    const previous = full(before);
    const after = { ...before };
    edit(after);
    const result = await incremental(before, after, previous);
    expect(result).not.toBeNull();
    const whole = full(after);
    expect(Object.keys(whole.manifest.files)).toEqual(
      expect.arrayContaining(["_content/chrome.json", "live/final/posts.json"])
    );
    expect(result?.manifest.files).toEqual(whole.manifest.files);
    expect(result?.index).toEqual(whole.index);
  });
});
