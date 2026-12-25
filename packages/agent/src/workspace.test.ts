import { describe, expect, it } from "vitest";

import { MemoryBlobStore, blobKey, commitSourceTree, snapshotPrefix } from "@flagstage/storage";
import type { SourceEntry } from "@flagstage/storage";

import { handEditedPages } from "./site-tools/guard";
import {
  workspaceBudget,
  pathsForTool,
  selectStaged,
  stageFiles,
  workspaceSource
} from "./workspace";

function entries(paths: string[], sizes: Record<string, number> = {}): Map<string, SourceEntry> {
  return new Map(paths.map((path) => [path, { hash: "0".repeat(64), size: sizes[path] ?? 100 }]));
}

function bigSite(pages = 300): string[] {
  const paths = [
    "index.html",
    "about/index.html",
    "contact/index.html",
    "_inc/header.html",
    "_inc/footer.html",
    "_templates/listing.html",
    ".flagstage/listings.json",
    ".flagstage/skills/site/SKILL.md",
    ".flagstage/baseline.json",
    ".flagstage/drift.json",
    "assets/site.css",
    "assets/app.js",
    "assets/big.js"
  ];
  for (let index = 0; index < pages; index += 1) {
    paths.push(`news/${index}/index.html`, `assets/img-${index}.png`);
  }
  return paths;
}

describe("starting files for the editor", () => {
  it("keeps large media out of the editor even on a one-page site", () => {
    expect(
      selectStaged(entries(["index.html", "film.mp4"], { "film.mp4": 3 * 1024 ** 3 }), "edit")
    ).toEqual(["index.html"]);
  });
  it("hands a small site over whole", () => {
    const all = bigSite(20);
    expect(selectStaged(entries(all), "Change the headline")).toEqual(all);
  });

  it("starts a large site with what every edit needs and no pages that were not named", () => {
    const all = bigSite();
    const staged = selectStaged(entries(all, { "assets/big.js": 900_000 }), "Change the headline");
    expect(staged).toContain("index.html");
    expect(staged).toContain("_inc/header.html");
    expect(staged).toContain("_inc/footer.html");
    expect(staged).toContain("_templates/listing.html");
    expect(staged).toContain(".flagstage/listings.json");
    expect(staged).toContain(".flagstage/skills/site/SKILL.md");
    expect(staged).toContain("assets/site.css");
    expect(staged).toContain("assets/app.js");
    expect(staged).not.toContain("assets/big.js");
    expect(staged).not.toContain(".flagstage/baseline.json");
    expect(staged).not.toContain(".flagstage/drift.json");
    expect(staged.some((path) => path.startsWith("news/"))).toBe(false);
    expect(staged.some((path) => path.endsWith(".png"))).toBe(false);
    expect(staged.length).toBeLessThan(15);
  });

  it("loads the pages a request names by path or by folder", () => {
    const all = bigSite();
    const staged = selectStaged(
      entries(all),
      "On /news/42/ fix the date, and update the contact page. Also see news/7/index.html."
    );
    expect(staged).toContain("news/42/index.html");
    expect(staged).toContain("contact/index.html");
    expect(staged).toContain("news/7/index.html");
    expect(staged).not.toContain("news/8/index.html");
    expect(staged).not.toContain("about/index.html");
  });

  it("caps how many pages one request can pull in", () => {
    const all = bigSite();
    const words = Array.from({ length: 80 }, (_, index) => `/news/${index}/`).join(" ");
    const staged = selectStaged(entries(all), words);
    expect(staged.filter((path) => path.startsWith("news/"))).toHaveLength(25);
  });

  it("uses the threshold it is given", () => {
    const all = bigSite(30);
    expect(selectStaged(entries(all), "x", { fullBelowPages: 10 }).length).toBeLessThan(all.length);
    expect(selectStaged(entries(all), "x", { fullBelowPages: 100 })).toEqual(all);
  });

  it("reads staged files from the snapshot's blobs", async () => {
    const store = new MemoryBlobStore();
    const prefix = snapshotPrefix("site-1", "a");
    const committed = await commitSourceTree(store, {
      siteId: "site-1",
      storagePrefix: prefix,
      parent: null,
      files: new Map([
        ["a.html", new TextEncoder().encode("A")],
        ["b.html", new TextEncoder().encode("B")]
      ])
    });
    const source = workspaceSource(store, committed.manifest);
    const staged = await stageFiles(source, ["b.html", "a.html"]);
    expect([...staged.keys()]).toEqual(["a.html", "b.html"]);
    expect(await source.read("missing.html")).toBeNull();
  });

  it("refuses a blob whose bytes do not match the hash the manifest lists", async () => {
    const store = new MemoryBlobStore();
    const committed = await commitSourceTree(store, {
      siteId: "site-1",
      storagePrefix: snapshotPrefix("site-1", "a"),
      parent: null,
      files: new Map([["a.html", new TextEncoder().encode("A")]])
    });
    const entry = committed.manifest.files["a.html"];
    await store.put(
      blobKey(committed.manifest.blobs, entry?.hash ?? ""),
      new TextEncoder().encode("corrupt!")
    );
    const source = workspaceSource(store, committed.manifest);
    await expect(source.read("a.html")).rejects.toThrow(/does not match/);
  });
});

describe("pages a tool call needs", () => {
  const all = entries(bigSite(60));

  it("is the one page for read_page", () => {
    expect(pathsForTool("read_page", { path: "news/3/index.html" }, all)).toEqual([
      "news/3/index.html"
    ]);
    expect(pathsForTool("read_page", { path: "/news/3/index.html" }, all)).toEqual([
      "news/3/index.html"
    ]);
    expect(pathsForTool("read_page", { path: "news/999/index.html" }, all)).toEqual([]);
    expect(pathsForTool("read_page", { path: "assets/site.css" }, all)).toEqual([
      "assets/site.css"
    ]);
  });

  it("is the pages a glob matches, or every page without one", () => {
    const some = pathsForTool("find_pages", { glob: "news/1*/index.html" }, all);
    expect(some.every((path) => /^news\/1\d?\/index\.html$/.test(path))).toBe(true);
    expect(some).toContain("news/10/index.html");
    expect(some).not.toContain("news/2/index.html");
    const every = pathsForTool("find_pages", { text: "marina" }, all);
    expect(every).toContain("about/index.html");
    expect(every).toContain("news/59/index.html");
    expect(every).not.toContain("_inc/header.html");
    expect(every).not.toContain("assets/img-1.png");
  });

  it("covers the editing tools the same way", () => {
    for (const tool of ["set_meta", "retag", "replace_text", "list_links"]) {
      expect(pathsForTool(tool, { glob: "about/*" }, all)).toEqual(["about/index.html"]);
    }
  });

  it("needs no pages for a tool that works on includes", () => {
    expect(pathsForTool("edit_include", { path: "_inc/footer.html" }, all)).toEqual([
      "_inc/footer.html"
    ]);
    expect(pathsForTool("replace_text", { scope: "includes" }, all)).toEqual([]);
    expect(pathsForTool("list_links", { scope: "includes", pattern: "/x" }, all)).toEqual([]);
    expect(pathsForTool("unknown_tool", {}, all)).toEqual([]);
  });
});

describe("the hand-edit guard with part of the site", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const staged = new Map([
    ["a.html", encode("a")],
    ["b.html", encode("b")],
    ["_inc/x.html", encode("x")]
  ]);

  it("does not count a staged page that is missing from the result as edited", () => {
    const after = new Map([["a.html", encode("a2")]]);
    expect(handEditedPages(staged, after, [], { removed: [] })).toEqual(["a.html"]);
  });

  it("counts a page deleted by hand and a page written that was never staged", () => {
    const after = new Map([["fresh.html", encode("new")]]);
    expect(handEditedPages(staged, after, [], { removed: ["b.html"] })).toEqual([
      "b.html",
      "fresh.html"
    ]);
  });

  it("counts a page deleted by hand that was never staged", () => {
    expect(handEditedPages(staged, new Map(), [], { removed: ["far/page.html"] })).toEqual([
      "far/page.html"
    ]);
  });

  it("leaves out pages a tool changed, and includes", () => {
    const after = new Map([
      ["a.html", encode("a2")],
      ["far/away.html", encode("changed by a tool")],
      ["_inc/x.html", encode("x2")]
    ]);
    const log = [{ mode: "apply", files: ["a.html", "far/away.html"] }];
    expect(handEditedPages(staged, after, log, { removed: [] })).toEqual([]);
  });

  it("is unchanged for a whole result", () => {
    const after = new Map(staged);
    after.set("a.html", encode("a2"));
    expect(handEditedPages(staged, after, [])).toEqual(["a.html"]);
    expect(handEditedPages(staged, new Map(staged), [])).toEqual([]);
  });
});

it("bounds core files, named pages and cumulative lazy tool reads", async () => {
  const mib = 1024 ** 2;
  const files = entries([
    "index.html",
    "news.html",
    ...Array.from({ length: 15 }, (_, i) => "_inc/" + i)
  ]);
  for (const [path, file] of files) file.size = path === "news.html" ? 600 * mib : 4 * mib;
  const staged = selectStaged(files, "news");
  expect(staged).toHaveLength(8);
  expect(staged).not.toContain("news.html");
  const reserve = workspaceBudget();
  reserve([4 * mib]);
  reserve(Array(7).fill(4 * mib));
  expect(() => reserve([1])).toThrow("workspace limit");
  await expect(
    stageFiles(
      {
        entries: files,
        read: async () => {
          throw new Error("unexpected read");
        }
      },
      ["news.html"]
    )
  ).rejects.toThrow("workspace limit");
});
