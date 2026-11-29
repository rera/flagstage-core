import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import "../index";
import type { PageFacts, SiteIndex } from "../types";
import { extractPageFacts } from "../facts";
import { relatedPages } from "./related";

const story = (title: string, ld: Record<string, unknown>, extra = "", body = "") =>
  `<!doctype html><html><head><title>${title}</title>
<script type="application/ld+json">${JSON.stringify({ "@type": "Article", headline: title, datePublished: "2026-01-01", ...ld })}</script>${extra}</head><body><h1>${title}</h1>${body}</body></html>`;

const SITE: Record<string, string> = {
  "a.html": story(
    "Alpha",
    {
      articleSection: "News",
      keywords: "putting",
      isPartOf: { "@type": "CreativeWorkSeries", name: "Green school" }
    },
    '<meta name="flagstage:ref" content="/d.html">'
  ),
  "b.html": story("Bravo", {
    articleSection: "News",
    keywords: "putting,chipping",
    datePublished: "2026-02-01"
  }),
  "c.html": story("Charlie", {
    articleSection: "Tips",
    keywords: "putting",
    datePublished: "2026-03-01",
    isPartOf: { "@type": "CreativeWorkSeries", name: "Green school" }
  }),
  "d.html": story("Delta", { articleSection: "Other", datePublished: "2025-01-01" }),
  "e.html": '<title>Elsewhere</title><meta property="article:section" content="News">'
};

function indexOf(files: Record<string, string>): SiteIndex {
  return {
    pages: Object.entries(files)
      .map(([path, html]) => extractPageFacts(path, html))
      .sort((a, b) => (a.path < b.path ? -1 : 1))
  };
}

const defaults = { mode: "both", taxonomies: [] as string[], sameType: true } as const;

const at = (index: SiteIndex, path: string): PageFacts => {
  const found = index.pages.find((page) => page.path === path);
  if (!found) throw new Error(path);
  return found;
};

describe("relatedPages", () => {
  it("lists pages the page points at first, then pages that share terms, best match first", () => {
    const index = indexOf(SITE);
    const items = relatedPages({ page: at(index, "a.html"), index, args: {} }, defaults);
    expect(items.map((item) => [item.page.path, item.slot])).toEqual([
      ["d.html", "recommended"],
      ["c.html", "related"],
      ["b.html", "related"]
    ]);
  });

  it("matches on shared terms by series, category, then tag, newest first on a tie", () => {
    const index = indexOf(SITE);
    const items = relatedPages({ page: at(index, "b.html"), index, args: {} }, defaults);
    expect(items.map((item) => item.page.path)).toEqual(["a.html", "c.html"]);
  });

  it("can use only references, or only shared terms, or only some taxonomies", () => {
    const index = indexOf(SITE);
    const page = at(index, "a.html");
    expect(
      relatedPages({ page, index, args: {} }, { ...defaults, mode: "references" }).map(
        (i) => i.page.path
      )
    ).toEqual(["d.html"]);
    expect(
      relatedPages({ page, index, args: { mode: "taxonomy" } }, defaults).map((i) => i.page.path)
    ).toEqual(["c.html", "b.html"]);
    expect(
      relatedPages(
        { page, index, args: {} },
        { ...defaults, mode: "taxonomy", taxonomies: ["tags"] }
      ).map((i) => i.page.path)
    ).toEqual(["c.html", "b.html"]);
    expect(
      relatedPages(
        { page, index, args: {} },
        { ...defaults, mode: "taxonomy", taxonomies: ["series"] }
      ).map((i) => i.page.path)
    ).toEqual(["c.html"]);
  });

  it("only suggests the same type for shared terms unless told otherwise", () => {
    const index = indexOf(SITE);
    const page = at(index, "b.html");
    expect(
      relatedPages({ page, index, args: {} }, defaults).some((i) => i.page.path === "e.html")
    ).toBe(false);
    const found = relatedPages({ page, index, args: {} }, { ...defaults, sameType: false });
    expect(found.some((i) => i.page.path === "e.html")).toBe(true);
  });

  it("takes extra references from the block and skips ones the site does not have", () => {
    const index = indexOf(SITE);
    const items = relatedPages(
      {
        page: at(index, "d.html"),
        index,
        args: { refs: "/c, https://x.test/b.html?x=1,/missing,d.html" }
      },
      defaults
    );
    expect(items.map((item) => item.page.path)).toEqual(["c.html", "b.html"]);
  });

  it("gives nothing to a page the index does not hold", () => {
    expect(relatedPages({ page: null, index: indexOf(SITE), args: {} }, defaults)).toEqual([]);
  });

  it("caps candidates contributed by one very common term", () => {
    const pages = Array.from({ length: 1_002 }, (_, index): PageFacts => ({
      id: String(index),
      type: "article",
      path: `${String(index).padStart(4, "0")}.html`,
      url: `/${index}.html`,
      title: String(index),
      description: "",
      date: "2026-01-01",
      author: "",
      section: "News",
      tags: [],
      taxonomy: { category: ["News"] },
      refs: [],
      image: "",
      imageAlt: "",
      imageWidth: 0,
      imageHeight: 0,
      fields: {}
    }));
    const index = { pages };
    const items = relatedPages(
      { page: pages[pages.length - 1] ?? null, index, args: {} },
      defaults
    );
    expect(items).toHaveLength(1_000);
    expect(items[0]?.page.path).toBe("0000.html");
    expect(items.at(-1)?.page.path).toBe("0999.html");
  });
});

const blockPage = (extra: string) =>
  story("Alpha", { articleSection: "News", keywords: "putting" }, "", extra);

describe("the related collection source", () => {
  it("renders a block on each page from the index", () => {
    const build = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: { related: { enabled: true, settings: { limit: 2 } } }
      }),
      readFile: () => null
    });
    const block =
      '<ul class="more"><!--#collection source="related" limit="2" --><li><a href="{{url}}">{{title}}</a> {{slot}}</li><!--#collection /--></ul>';
    build?.page("a.html", blockPage(block));
    build?.page("b.html", SITE["b.html"] ?? "");
    build?.page("c.html", SITE["c.html"] ?? "");
    const files = new Map((build?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    expect(files.get("a.html")).toContain(
      '<ul class="more"><li><a href="/b.html">Bravo</a> related</li><li><a href="/c.html">Charlie</a> related</li></ul>'
    );
  });

  it("uses the plugin limit when the block does not override it", () => {
    const build = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: { related: { enabled: true, settings: { limit: 1 } } }
      }),
      readFile: () => null
    });
    const block =
      '<!--#collection source="related" --><a href="{{url}}">{{title}}</a><!--#collection /-->';
    build?.page("a.html", blockPage(block));
    build?.page("b.html", SITE["b.html"] ?? "");
    build?.page("c.html", SITE["c.html"] ?? "");
    const files = new Map((build?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    expect(files.get("a.html")?.match(/<a href=/g)).toHaveLength(1);
  });
});

describe("discovery", () => {
  const stories = (n: number) =>
    Array.from({ length: n }, (_, index) => ({
      path: `story/s${index}/index.html`,
      url: `https://www.example.test/story/s${index}/`,
      html: story(
        `S${index}`,
        {},
        "",
        `<main><p>Body</p><section class="story__more"><h2>More stories</h2><ul class="story__more-list">
<li class="item"><a class="link" href="/story/x${index}">First x${index}</a></li>
<li class="item"><a class="link" href="https://www.example.test/story/y${index}/?utm=1">Second</a></li>
<li class="item"><a href="https://elsewhere.test/z">Off site</a></li>
</ul></section></main>`
      )
    }));

  it("replaces a related list with a collection block that keeps its tags and its items' markup", () => {
    const found = discoverPlugins({ importer: "public", pages: stories(3), only: ["related"] });
    expect(found.config.plugins.related).toMatchObject({ enabled: true, settings: { limit: 2 } });
    const html = found.replaced.get("story/s0/index.html") ?? "";
    expect(html).toContain(
      '<ul class="story__more-list"><!--#collection source="related" limit="2" refs="/story/x0,/story/y0/" --><li class="item"><a class="link" href="{{url}}">{{title}}</a></li>\n<!--#collection /--></ul>'
    );
    expect(html).toContain("<h2>More stories</h2>");
    expect(html).not.toContain("First x0");
  });

  const claimed = (html: string) =>
    discoverPlugins({
      importer: "public",
      pages: ["a.html", "b.html"].map((path) => ({ path, html })),
      only: ["related"]
    }).claims.length / 2;
  const list = '<ul><li><a href="/p">P</a></li><li><a href="/q">Q</a></li></ul>';

  it("claims a list by its class, or by the heading of its container", () => {
    const wrap = (open: string, close: string) =>
      story("T", {}, "", `${open}<h3>Anything</h3>${list}${close}`);
    expect(claimed(wrap('<div class="related-posts">', "</div>"))).toBe(1);
    expect(claimed(wrap('<div id="jp-relatedposts">', "</div>"))).toBe(1);
    expect(claimed(wrap('<div class="sidebar">', "</div>"))).toBe(0);
    expect(claimed(story("T", {}, "", `<aside><h4>You may also like</h4>${list}</aside>`))).toBe(1);
  });

  it("finds the outer container once, and needs two links to this site", () => {
    expect(
      claimed(
        story(
          "T",
          {},
          "",
          `<div class="related"><section class="related-posts">${list}</section></div>`
        )
      )
    ).toBe(1);
    const thin = '<ul><li><a href="/p">P</a></li><li><a href="https://x.test/q">Q</a></li></ul>';
    expect(claimed(story("T", {}, "", `<div class="related">${thin}</div>`))).toBe(0);
  });

  it("leaves a site alone when only one page has a related list", () => {
    const found = discoverPlugins({ importer: "public", pages: stories(1), only: ["related"] });
    expect(found.config.plugins.related).toBeUndefined();
    expect(found.replaced.size).toBe(0);
  });

  it("builds the discovered pages back into the same list, from references", () => {
    const pages = stories(2);
    const target = (n: number) => story(`X${n}`, {}, "", "<p>x</p>");
    const found = discoverPlugins({ importer: "public", pages, only: ["related"] });
    const build = PluginBuild.create({
      configText: JSON.stringify(found.config),
      readFile: () => null
    });
    for (const page of pages) build?.page(page.path, found.replaced.get(page.path) ?? page.html);
    build?.page("story/x0/index.html", target(0));
    build?.page("story/y0/index.html", target(1));
    const out = new Map((build?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    expect(out.get("story/s0/index.html")).toContain(
      '<ul class="story__more-list"><li class="item"><a class="link" href="/story/x0/">X0</a></li>'
    );
    expect(out.get("story/s0/index.html")).toContain('href="/story/y0/">X1</a></li>\n</ul>');
  });
});
