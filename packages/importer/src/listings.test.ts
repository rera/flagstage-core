import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { bedrockListingDecide, type ListingDecide, type ListingDecision } from "@flagstage/ai";
import { buildSite, reviewPublish } from "@flagstage/sitebuild";
import { afterEach, describe, expect, it } from "vitest";

import { PLUGINS_PATH } from "@flagstage/plugins";

import { addBaseline } from "./baseline";
import { extractSharedBlocks, type CapturedFile, type ImportResult } from "./index";
import { scaffoldSite } from "./templates";

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const roots: string[] = [];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function pageFile(path: string, html: string): CapturedFile {
  return { path, body: encoder.encode(html), contentType: "text/html; charset=utf-8" };
}

function imported(pages: CapturedFile[]): ImportResult {
  return {
    pages,
    assets: [],
    redirects: [{ fromPath: "/old", toPath: "/", source: "test" }],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
}

const NAV = [
  ["/", "Home"],
  ["/news", "News"],
  ["/visit", "Visit"],
  ["/about", "About"]
] as const;

function header(active: string): string {
  const links = NAV.map(([href, label]) =>
    href === active
      ? `<a href="${href}" class="active" aria-current="page">${label}</a>`
      : `<a href="${href}">${label}</a>`
  ).join("");
  return `<header class="site-header">Grove header<nav>${links}</nav></header>`;
}

const FOOTER = `<footer class="site-footer">Grove footer for every page.</footer>`;

function shell(title: string, active: string, main: string, head = ""): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body>${header(active)}${main}${FOOTER}</body></html>`;
}

function day(index: number): string {
  return new Date(Date.UTC(2020, 0, index)).toISOString().slice(0, 10);
}

function article(
  path: string,
  id: string,
  index: number,
  section: string,
  hrefActive: string
): CapturedFile {
  const data = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: `Story ${id}`,
    datePublished: day(index),
    articleSection: section,
    keywords: ["grove"],
    description: `Deck ${id}`
  });
  return pageFile(
    path,
    shell(
      `Story ${id}`,
      hrefActive,
      `<main><article><h1>Story ${id}</h1><p>Deck ${id}</p></article></main>`,
      `<script type="application/ld+json">${data}</script>`
    )
  );
}

function pager(prev: string | null, next: string | null, extra = ""): string {
  const older = prev ? `<a class="prev" rel="prev" href="${prev}">Older</a>` : "";
  const newer = next ? `<a class="next" rel="next" href="${next}">Newer</a>` : "";
  return `<nav class="page-nav">${older}${newer}${extra}</nav>`;
}

async function run(pages: CapturedFile[], decide?: ListingDecide) {
  let calls = 0;
  const wrapped: ListingDecide = decide
    ? async (summary) => {
        calls += 1;
        return decide(summary);
      }
    : async () => {
        calls += 1;
        throw new Error("decide should not be called");
      };
  const result = await scaffoldSite(extractSharedBlocks(imported(pages)), { decide: wrapped });
  return { result, calls };
}

function text(file: CapturedFile | undefined): string {
  return decoder.decode(file?.body ?? new Uint8Array());
}

interface PaginationSettings {
  pageSize: number;
  numbering: string;
  urlScheme: string;
  groups: Array<{ id: string; match: string; base: string; pageSize?: number }>;
}

function listingsOf(result: ImportResult): PaginationSettings {
  const file = result.pages.find((item) => item.path === PLUGINS_PATH);
  const config = JSON.parse(text(file)) as {
    plugins: { pagination?: { enabled: boolean; source: string; settings: PaginationSettings } };
  };
  expect(config.plugins.pagination).toMatchObject({ enabled: true, source: "import" });
  return config.plugins.pagination!.settings;
}

function build(result: ImportResult): { src: string; out: string } {
  const root = mkdtempSync(join(tmpdir(), "listing-import-"));
  roots.push(root);
  const src = join(root, "src");
  const out = join(root, "out");
  for (const file of result.pages) {
    const abs = join(src, file.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, file.body);
  }
  buildSite({ sourceDir: src, outputDir: out });
  return { src, out };
}

describe("measured listings", () => {
  it("measures a 10-per-page newest-first /news/page/N/ list", async () => {
    const pages: CapturedFile[] = [];
    for (let index = 1; index <= 25; index += 1) {
      pages.push(article(`stories/${index}.html`, String(index), index, "Newsroom", "/news"));
    }
    const card = (id: number) =>
      `<article class="story-card"><h2><a href="/stories/${id}">Story ${id}</a></h2><p class="dek">Deck ${id}</p></article>`;
    const list = (ids: number[], nav: string) =>
      pageFile(
        ids[0] === 25 ? "news/index.html" : `news/page/${ids[0] === 15 ? 2 : 3}/index.html`,
        shell("News", "/news", `<main><h1>News</h1>${ids.map(card).join("")}${nav}</main>`)
      );
    pages.push(
      list([25, 24, 23, 22, 21, 20, 19, 18, 17, 16], pager("/news/page/2/", null)),
      list([15, 14, 13, 12, 11, 10, 9, 8, 7, 6], pager("/news/page/3/", "/news/")),
      list([5, 4, 3, 2, 1], pager(null, "/news/page/2/")),
      pageFile(
        "notes/index.html",
        shell("Notes", "/about", `<main><h1>Notes</h1>${[1, 2, 3].map(card).join("")}</main>`)
      )
    );

    const { result, calls } = await run(pages);
    expect(calls).toBe(0);
    const listings = listingsOf(result);
    expect(listings.pageSize).toBe(10);
    expect(listings.groups.map((group) => group.match)).toEqual(["all"]);
    expect(listings.groups[0]?.pageSize).toBe(10);
    expect(listings.groups[0]?.base).toBe("/news");
    expect(listings.numbering).toBe("fresh");
    expect(listings.urlScheme).toBe("path");
    expect(result.pages.some((file) => file.path === ".flagstage/listings.json")).toBe(false);

    const template = text(result.pages.find((file) => file.path === "_templates/listing.html"));
    expect(template).toContain('class="story-card"');
    expect(template).toContain('class="dek"');
    expect(template).toContain("<!--#listing item -->");
    expect(template).toContain('href="{{url}}"');
    expect(template).toContain("{{heading}}");
    expect(template).toContain('class="page-nav"');
    expect(template).toContain(">Older<");
    expect(template).toContain('href="{{prev}}"');
    expect(template).toContain('href="{{next}}"');
    expect(template).toContain('<!--#include virtual="/_inc/header.html"');
    expect(template).not.toContain("Story 15");
    expect((template.match(/class="story-card"/g) ?? []).length).toBe(1);

    const paths = result.pages.map((file) => file.path);
    expect(paths).not.toContain("news/index.html");
    expect(paths).not.toContain("news/page/2/index.html");
    expect(paths).not.toContain("news/page/3/index.html");
    expect(paths).toContain("notes/index.html");
    expect(paths).toContain("stories/1.html");
    expect(result.redirects).toEqual(
      expect.arrayContaining([{ fromPath: "/old", toPath: "/", source: "test" }])
    );
    expect(result.redirects.filter((redirect) => redirect.source === "listing")).toEqual([]);
    expect(
      result.report.uncertain.some(
        (item) => item.page === "notes/index.html" && item.kind === "listing"
      )
    ).toBe(true);

    const checked = addBaseline(
      result,
      pages.map((file) => ({ path: file.path, html: text(file) }))
    );
    const reviewed = build(checked);
    const checks = reviewPublish({
      sourceDir: reviewed.src,
      outputDir: reviewed.out,
      mode: "import"
    });
    expect(checks.blocked).toBe(false);
    expect(checks.missing).toEqual([]);

    const { out } = build(result);
    const news = readFileSync(join(out, "news/index.html"), "utf8");
    expect(news).toContain("Grove header");
    expect(news).toContain("Grove footer");
    expect(news).not.toContain("<!--#include");
    expect(news).toContain('class="story-card"');
    expect(news).toContain('href="/stories/25.html"');
    expect(news.indexOf("/stories/25.html")).toBeLessThan(news.indexOf("/stories/21.html"));
    expect(news).not.toContain('href="/stories/15.html"');
    expect(news).toContain('<a class="prev" rel="next" href="/news/page/2/">Older</a>');
    const third = readFileSync(join(out, "news/page/3/index.html"), "utf8");
    expect(third).toContain('<a class="next" rel="prev" href="/news/page/2/">Newer</a>');
    const second = readFileSync(join(out, "news/page/2/index.html"), "utf8");
    expect(second).toContain('href="/stories/15.html"');
    expect(second).toContain('href="/stories/6.html"');
    expect(second).not.toContain('href="/stories/16.html"');
    expect(third).toContain('href="/stories/1.html"');
    expect(third).not.toContain('href="/stories/6.html"');
  });

  it("measures a 50-per-page oldest-first ?page=N list", async () => {
    const pages: CapturedFile[] = [];
    for (let index = 1; index <= 107; index += 1) {
      pages.push(article(`stories/${index}.html`, String(index), index, "Archive", "/archive"));
    }
    const card = (id: number) =>
      `<li class="entry"><a href="/stories/${id}">Story ${id}</a><p class="kicker">Deck ${id}</p></li>`;
    const slice = (start: number, count: number) => {
      const ids: number[] = [];
      for (let id = start + count - 1; id >= start; id -= 1) ids.push(id);
      return ids;
    };
    const add = (
      number: number,
      start: number,
      count: number,
      prev: number | null,
      next: number | null
    ) => {
      pages.push(
        pageFile(
          `archive/index.html?page=${number}`,
          shell(
            "Archive",
            "/archive",
            `<main><h1>Archive</h1><ul class="entries">${slice(start, count).map(card).join("")}</ul>${pager(
              prev ? `/archive/?page=${prev}` : null,
              next ? `/archive/?page=${next}` : null
            )}</main>`
          )
        )
      );
    };
    add(1, 1, 50, null, 2);
    add(2, 51, 50, 1, 3);
    add(3, 101, 7, 2, null);

    const { result, calls } = await run(pages);
    expect(calls).toBe(0);
    const listings = listingsOf(result);
    expect(listings.pageSize).toBe(50);
    expect(listings.groups[0]?.pageSize).toBe(50);
    expect(listings.groups[0]?.base).toBe("/archive");
    expect(listings.numbering).toBe("stable");
    expect(listings.urlScheme).toBe("path");
    const template = text(result.pages.find((file) => file.path === "_templates/listing.html"));
    expect(template).toContain('class="entry"');
    expect(template).toContain('class="kicker"');
    expect(template).toContain("{{heading}}");
    expect(template).toContain('class="page-nav"');
    expect((template.match(/class="entry"/g) ?? []).length).toBe(1);
    expect(result.pages.some((file) => file.path.includes("?page="))).toBe(false);
    expect(result.redirects).toEqual(
      expect.arrayContaining([
        { fromPath: "/archive/?page=1", toPath: "/archive/page/1/", source: "listing" },
        { fromPath: "/archive/?page=2", toPath: "/archive/page/2/", source: "listing" },
        { fromPath: "/archive/?page=3", toPath: "/archive/page/3/", source: "listing" }
      ])
    );

    const { out } = build(result);
    const first = readFileSync(join(out, "archive/page/1/index.html"), "utf8");
    expect(first).toContain("Grove header");
    expect(first).toContain("Grove footer");
    expect(first).not.toContain("<!--#include");
    expect(first).toContain('class="entry"');
    expect(first.indexOf("/stories/50.html")).toBeLessThan(first.indexOf("/stories/1.html"));
    expect(first).not.toContain("/stories/51.html");
    const landing = readFileSync(join(out, "archive/index.html"), "utf8");
    expect(landing).toContain('href="/stories/107.html"');
    expect(landing).toContain('href="/stories/58.html"');
    expect(landing).not.toContain('href="/stories/57.html"');
  });

  it("asks decide when page sizes disagree and keeps a valid low-confidence reply", async () => {
    const pages = mixedPages();
    const { result, calls } = await run(pages, async () => ({
      pageSize: 12,
      itemSelector: "li.post",
      urlPattern: "/mixed/page/{n}/",
      order: "newest-first",
      group: "all",
      confidence: 0.4,
      reason: "sizes disagree"
    }));
    expect(calls).toBe(1);
    expect(listingsOf(result).groups[0]?.pageSize).toBe(12);
    const template = text(result.pages.find((file) => file.path === "_templates/listing.html"));
    expect(template).toContain('class="post"');
    expect(template).toContain("{{heading}}");
    expect(template).toContain('class="bit"');
    const note = result.report.uncertain.find(
      (item) => item.kind === "listing" && item.detail.includes("Low-confidence")
    );
    expect(note?.detail).toContain("sizes disagree");
    expect(note?.detail).toContain("li.post");
  });

  it("falls back when the model reply is impossible or the model throws", async () => {
    const pages = mixedPages();
    const invalid = await run(pages, async () => ({
      pageSize: 99,
      itemSelector: "li.post",
      urlPattern: "/mixed/page/{n}/",
      order: "newest-first",
      group: "all",
      confidence: 0.9,
      reason: "too big"
    }));
    expect(invalid.calls).toBe(1);
    expect(listingsOf(invalid.result).pageSize).toBe(10);
    expect(
      invalid.result.report.uncertain.some((item) => item.detail.includes("did not match"))
    ).toBe(true);

    const thrown = await run(pages, async () => {
      throw new Error("bedrock down");
    });
    expect(thrown.calls).toBe(1);
    expect(listingsOf(thrown.result).pageSize).toBe(10);
    expect(thrown.result.report.uncertain.some((item) => item.detail.includes("unavailable"))).toBe(
      true
    );
  });

  it("uses the measured guess when the decision model is off", async () => {
    let sent = false;
    const decide = bedrockListingDecide({
      region: "us-east-1",
      settings: {
        decisionEnabled: false,
        decisionModel: { provider: "bedrock", modelId: "should-not-run" }
      },
      send: async () => {
        sent = true;
        return "{}";
      }
    });
    const { result, calls } = await run(mixedPages(), decide);
    expect(calls).toBe(1);
    expect(sent).toBe(false);
    expect(listingsOf(result).groups[0]?.pageSize).toBe(10);
    expect(
      result.report.uncertain.some((item) => item.detail.includes("Measurements disagreed"))
    ).toBe(true);
    expect(result.report.uncertain.some((item) => item.detail.includes("unavailable"))).toBe(false);
  });

  it("treats a reply as low confidence only below the stored threshold", async () => {
    const pages = mixedPages();
    const decision: ListingDecision = {
      pageSize: 12,
      itemSelector: "li.post",
      urlPattern: "/mixed/page/{n}/",
      order: "newest-first",
      group: "all",
      confidence: 0.4,
      reason: "sizes disagree"
    };
    const flagged = await run(pages, async () => decision);
    expect(
      flagged.result.report.uncertain.some((item) => item.detail.includes("Low-confidence"))
    ).toBe(true);

    const kept = await scaffoldSite(extractSharedBlocks(imported(pages)), {
      decide: async () => decision,
      confidenceThreshold: 0.3
    });
    expect(listingsOf(kept).groups[0]?.pageSize).toBe(12);
    expect(kept.report.uncertain.some((item) => item.detail.includes("Low-confidence"))).toBe(
      false
    );
  });

  it("maps a section list onto a {section} group", async () => {
    const pages: CapturedFile[] = [];
    for (let index = 1; index <= 4; index += 1) {
      pages.push(article(`city/${index}.html`, `c${index}`, index, "City", "/sections/city"));
    }
    for (let index = 1; index <= 4; index += 1) {
      pages.push(
        article(`sports/${index}.html`, `s${index}`, index + 10, "Sports", "/sections/sports")
      );
    }
    const card = (id: number) =>
      `<article class="city-card"><h2><a href="/city/${id}">City ${id}</a></h2></article>`;
    const list = (number: number, ids: number[], prev: string | null, next: string | null) =>
      pageFile(
        `sections/city/page/${number}/index.html`,
        shell(
          "City",
          "/sections/city",
          `<main><h1>City</h1>${ids.map(card).join("")}${pager(prev, next)}</main>`
        )
      );
    pages.push(
      list(1, [1, 2], null, "/sections/city/page/2/"),
      list(2, [3, 4], "/sections/city/page/1/", null)
    );

    const { result, calls } = await run(pages);
    expect(calls).toBe(0);
    const group = listingsOf(result).groups[0];
    expect(group?.match).toBe("section");
    expect(group?.pageSize).toBe(2);
    expect(group?.base).toBe("/sections/{section}");
    const template = text(result.pages.find((file) => file.path === "_templates/listing.html"));
    expect(template).toContain('class="city-card"');
    expect(template).toContain("{{heading}}");
    expect(result.pages.some((file) => file.path.startsWith("sections/city/page/"))).toBe(false);
    expect(result.redirects.filter((redirect) => redirect.source === "listing")).toEqual([]);

    const { out } = build(result);
    const landing = readFileSync(join(out, "sections/city/index.html"), "utf8");
    expect(landing).toContain("Grove header");
    expect(landing).toContain("Grove footer");
    expect(landing).not.toContain("<!--#include");
    expect(landing).toContain('class="city-card"');
    expect(landing).toContain('href="/city/4.html"');
  });
});

function stories(count: number, section = "Newsroom"): CapturedFile[] {
  const out: CapturedFile[] = [];
  for (let index = 1; index <= count; index += 1) {
    out.push(article(`stories/${index}.html`, String(index), index, section, "/news"));
  }
  return out;
}

/** A list crawled newest-first: page 1 holds the newest stories and "Older" leads to the next number. */
function newestFirst(
  total: number,
  size: number,
  title: string,
  active: string,
  where: { path(n: number): string; href(n: number): string }
): CapturedFile[] {
  const card = (id: number) =>
    `<article class="story-card"><h2><a href="/stories/${id}">Story ${id}</a></h2><p class="dek">Deck ${id}</p></article>`;
  const count = Math.ceil(total / size);
  const files: CapturedFile[] = [];
  for (let n = 1; n <= count; n += 1) {
    const ids: number[] = [];
    for (let id = total - (n - 1) * size; id > Math.max(0, total - n * size); id -= 1) ids.push(id);
    files.push(
      pageFile(
        where.path(n),
        shell(
          title,
          active,
          `<main><h1>${title}</h1>${ids.map(card).join("")}${pager(
            n < count ? where.href(n + 1) : null,
            n > 1 ? where.href(n - 1) : null
          )}</main>`
        )
      )
    );
  }
  return files;
}

describe("measured lists on the Pagination plugin", () => {
  it("keeps ?offset= addresses as the offset scheme and serves them through an edge rule", async () => {
    const pages = [
      ...stories(25),
      ...newestFirst(25, 10, "News", "/news", {
        path: (n) => (n === 1 ? "news/index.html" : `news/index.html?offset=${(n - 1) * 10}`),
        href: (n) => (n === 1 ? "/news/" : `/news/?offset=${(n - 1) * 10}`)
      })
    ];
    const { result, calls } = await run(pages);
    expect(calls).toBe(0);
    const settings = listingsOf(result);
    expect(settings).toMatchObject({ pageSize: 10, numbering: "fresh", urlScheme: "offset" });
    expect(settings.groups[0]).toMatchObject({ base: "/news", match: "all", pageSize: 10 });
    expect(result.redirects.filter((redirect) => redirect.source === "listing")).toEqual([]);
    expect(result.pages.some((file) => file.path.includes("?offset="))).toBe(false);

    const { out } = build(result);
    expect(readFileSync(join(out, "news/page/2/index.html"), "utf8")).toContain(
      'href="/stories/15.html"'
    );
    const landing = readFileSync(join(out, "news/index.html"), "utf8");
    expect(landing).toContain('href="/news?offset=10"');
    const edge = JSON.parse(readFileSync(join(out, "_flagstage/edge.json"), "utf8")) as {
      rules: Array<Record<string, unknown>>;
    };
    expect(edge.rules).toEqual([
      expect.objectContaining({ kind: "query-rewrite", path: "/news", param: "offset", size: 10 })
    ]);
  });

  it("redirects an address the plugin does not serve to the same page", async () => {
    const pages = [
      ...stories(25),
      ...newestFirst(25, 10, "News", "/news", {
        path: (n) => (n === 1 ? "news/index.html" : `news/page/${n}.html`),
        href: (n) => (n === 1 ? "/news/" : `/news/page/${n}.html`)
      })
    ];
    const { result } = await run(pages);
    expect(listingsOf(result)).toMatchObject({ numbering: "fresh", urlScheme: "path" });
    expect(result.redirects.filter((redirect) => redirect.source === "listing")).toEqual([
      { fromPath: "/news/page/2.html", toPath: "/news/page/2/", source: "listing" },
      { fromPath: "/news/page/3.html", toPath: "/news/page/3/", source: "listing" }
    ]);
    expect(result.pages.some((file) => file.path === "news/page/2.html")).toBe(false);
  });

  it("keeps a list that cannot keep its numbers reachable, sends only unserved addresses to the landing page, and says so", async () => {
    const archive = newestFirst(25, 10, "Archive", "/archive", {
      path: (n) => (n === 1 ? "archive/index.html" : `archive/page/${n}/index.html`),
      href: (n) => (n === 1 ? "/archive/" : `/archive/page/${n}/`)
    });
    const news = newestFirst(25, 10, "News", "/news", {
      path: (n) => (n === 1 ? "news/index.html" : `news/page/${n}/index.html`),
      href: (n) => (n === 1 ? "/news/" : `/news/page/${n}/`)
    });
    const oldestFirst = [1, 2, 3].map((n) => {
      const ids = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
        .map((i) => (n - 1) * 10 + i + 1)
        .filter((id) => id <= 25);
      return pageFile(
        `notes/page/${n}/index.html`,
        shell(
          "Notes",
          "/notes",
          `<main><h1>Notes</h1>${ids
            .map(
              (id) =>
                `<article class="story-card"><h2><a href="/stories/${id}">Story ${id}</a></h2><p class="dek">Deck ${id}</p></article>`
            )
            .join(
              ""
            )}${pager(n > 1 ? `/notes/page/${n - 1}/` : null, n < 3 ? `/notes/page/${n + 1}/` : null)}</main>`
        )
      );
    });
    const { result } = await run([...stories(25), ...news, ...archive, ...oldestFirst]);
    const settings = listingsOf(result);
    expect(settings.numbering).toBe("fresh");
    expect(settings.groups.map((group) => group.base).sort()).toEqual([
      "/archive",
      "/news",
      "/notes"
    ]);
    const listing = result.redirects.filter((redirect) => redirect.source === "listing");
    expect(listing).toEqual([{ fromPath: "/notes/page/1/", toPath: "/notes/", source: "listing" }]);
    expect(
      result.report.uncertain.some(
        (item) =>
          item.page.startsWith("notes/page/") && item.detail.includes("count from the other end")
      )
    ).toBe(true);

    const { out } = build(result);
    expect(readFileSync(join(out, "notes/index.html"), "utf8")).toContain('href="/notes/page/2/"');
    for (const redirect of listing) {
      const file = `${redirect.fromPath.slice(1)}${redirect.fromPath.endsWith("/") ? "index.html" : ""}`;
      expect(existsSync(join(out, file)), `${redirect.fromPath} hides a built page`).toBe(false);
    }
  });

  it("orients the pager by the site's numbering when the template comes from a list numbered the other way", async () => {
    const blog = newestFirst(40, 10, "Blog", "/blog", {
      path: (n) => (n === 1 ? "blog/index.html" : `blog/page/${n}/index.html`),
      href: (n) => (n === 1 ? "/blog/" : `/blog/page/${n}/`)
    });
    const notesPage = (path: string, ids: number[], older: number | null, newer: number | null) =>
      pageFile(
        path,
        shell(
          "Notes",
          "/notes",
          `<main><h1>Notes</h1>${ids
            .map(
              (id) =>
                `<article class="story-card"><h2><a href="/stories/${id}">Story ${id}</a></h2><p class="dek">Deck ${id}</p></article>`
            )
            .join(
              ""
            )}${pager(older ? `/notes/page/${older}/` : null, newer ? `/notes/page/${newer}/` : null)}</main>`
        )
      );
    const notes = [1, 2, 3, 4].map((n) =>
      notesPage(
        `notes/page/${n}/index.html`,
        Array.from({ length: 10 }, (_, i) => n * 10 - i),
        n > 1 ? n - 1 : null,
        n < 4 ? n + 1 : null
      )
    );
    notes.push(
      notesPage(
        "notes/index.html",
        Array.from({ length: 10 }, (_, i) => 40 - i),
        3,
        null
      )
    );
    const { result } = await run([...stories(40), ...blog, ...notes]);
    const settings = listingsOf(result);
    expect(settings.numbering).toBe("fresh");
    expect(settings.groups.map((group) => group.base)).toEqual(["/blog", "/notes"]);

    const { out } = build(result);
    const blogLanding = readFileSync(join(out, "blog/index.html"), "utf8");
    expect(blogLanding).toMatch(/<a [^>]*href="\/blog\/page\/2\/"[^>]*>Older<\/a>/);
    const notesSecond = readFileSync(join(out, "notes/page/2/index.html"), "utf8");
    expect(notesSecond).toMatch(/<a [^>]*href="\/notes\/page\/3\/"[^>]*>Older<\/a>/);
    expect(notesSecond).toMatch(/<a [^>]*href="\/notes\/"[^>]*>Newer<\/a>/);
  });

  it("writes settings that build when discovery chose a mode stable numbering cannot use", async () => {
    const notes = [1, 2, 3].map((n) => {
      const ids = Array.from({ length: 10 }, (_, i) => (n - 1) * 10 + i + 1).filter(
        (id) => id <= 25
      );
      return pageFile(
        `notes/page/${n}/index.html`,
        shell(
          "Notes",
          "/notes",
          `<main><h1>Notes</h1>${ids
            .map(
              (id) =>
                `<article class="story-card"><h2><a href="/stories/${id}">Story ${id}</a></h2><p class="dek">Deck ${id}</p></article>`
            )
            .join(
              ""
            )}${pager(n > 1 ? `/notes/page/${n - 1}/` : null, n < 3 ? `/notes/page/${n + 1}/` : null)}</main>`
        )
      );
    });
    const discovered = pageFile(
      PLUGINS_PATH,
      JSON.stringify({
        version: 1,
        plugins: {
          pagination: { enabled: true, settings: { mode: "load-more" }, source: "import" }
        }
      })
    );
    const { result } = await run([...stories(25), ...notes, discovered]);
    expect(listingsOf(result).numbering).toBe("stable");
    const { out } = build(result);
    expect(readFileSync(join(out, "notes/page/2/index.html"), "utf8")).toContain(
      'href="/stories/11.html"'
    );
  });

  it("leaves the plugin entry and the crawled lists alone when a person set Pagination by hand", async () => {
    const pages = [
      ...stories(25),
      ...newestFirst(25, 10, "News", "/news", {
        path: (n) => (n === 1 ? "news/index.html" : `news/page/${n}/index.html`),
        href: (n) => (n === 1 ? "/news/" : `/news/page/${n}/`)
      }),
      pageFile(
        PLUGINS_PATH,
        JSON.stringify({
          version: 1,
          plugins: { pagination: { enabled: true, settings: { pageSize: 5 }, source: "manual" } }
        })
      )
    ];
    const { result } = await run(pages);
    const file = result.pages.find((item) => item.path === PLUGINS_PATH);
    expect(JSON.parse(text(file)).plugins.pagination.settings).toEqual({ pageSize: 5 });
    expect(result.pages.map((item) => item.path)).toContain("news/page/2/index.html");
    expect(result.redirects.filter((redirect) => redirect.source === "listing")).toEqual([]);
  });
});

function mixedPages(): CapturedFile[] {
  const pages: CapturedFile[] = [];
  for (let index = 1; index <= 30; index += 1) {
    pages.push(article(`stories/${index}.html`, String(index), index, "Mixed", "/mixed"));
  }
  const card = (id: number) =>
    `<li class="post"><a href="/stories/${id}">Story ${id}</a><span class="bit">a</span><span class="bit">b</span></li>`;
  const add = (path: string, ids: number[], prev: string | null, next: string | null) => {
    pages.push(
      pageFile(
        path,
        shell(
          "Mixed",
          "/mixed",
          `<main><h1>Mixed</h1><ul class="posts">${ids.map(card).join("")}</ul>${pager(prev, next, '<a href="?page=2">2</a>')}</main>`
        )
      )
    );
  };
  add("mixed/index.html", [30, 29, 28, 27, 26, 25, 24, 23], "/mixed/page/2/", null);
  add(
    "mixed/page/2/index.html",
    [22, 21, 20, 19, 18, 17, 16, 15, 14, 13],
    "/mixed/page/3/",
    "/mixed/"
  );
  add("mixed/page/3/index.html", [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1], null, "/mixed/page/2/");
  return pages;
}
