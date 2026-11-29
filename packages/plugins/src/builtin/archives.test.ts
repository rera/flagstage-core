import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { COLLECTIONS_PATH } from "../collections";
import { discoverPlugins } from "../discover";
import "../index";
import { getPlugin } from "../registry";

const article = (title: string, ld: Record<string, unknown>, date = "2026-01-01") =>
  `<!doctype html><html><head><title>${title}</title>
<script type="application/ld+json">${JSON.stringify({ "@type": "Article", headline: title, datePublished: date, ...ld })}</script></head><body><h1>${title}</h1></body></html>`;

const SITE: Record<string, string> = {
  "news/a.html": article("Alpha", { articleSection: "News", keywords: "putting" }, "2026-01-01"),
  "news/b.html": article("Bravo", { articleSection: "News" }, "2026-02-01"),
  "tips/c.html": article(
    "Charlie",
    {
      articleSection: ["Tips", "News"],
      isPartOf: { "@type": "CreativeWorkSeries", name: "Green school" }
    },
    "2026-03-01"
  ),
  "about.html": "<title>About</title>"
};

type Setup = {
  archives?: unknown[];
  files?: Record<string, string>;
  collections?: Record<string, unknown>;
};

function build({ archives, files = {}, collections }: Setup) {
  const all: Record<string, string> = { ...files };
  if (collections) all[COLLECTIONS_PATH] = JSON.stringify({ version: 1, collections });
  const pb = PluginBuild.create({
    configText: JSON.stringify({
      version: 1,
      plugins: { archives: { enabled: true, settings: archives ? { archives } : {} } }
    }),
    readFile: (path) => all[path] ?? null
  });
  for (const [path, html] of Object.entries(SITE)) pb?.page(path, html);
  const out = new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
  return { out, pb };
}

describe("archive generation", () => {
  it("generates nothing until an archive is added", () => {
    const { out } = build({});
    expect([...out.keys()]).toEqual([]);
  });

  it("writes one page for every term of a taxonomy, listing its pages newest first", () => {
    const { out } = build({
      archives: [{ taxonomy: "category", base: "/category/{term}", title: "Category: {term}" }]
    });
    expect([...out.keys()].sort()).toEqual([
      "category/news/index.html",
      "category/tips/index.html"
    ]);
    const news = out.get("category/news/index.html") ?? "";
    expect(news).toContain("<title>Category: News</title>");
    expect(news).toContain("<h1>Category: News</h1>");
    expect(news.match(/<a href="([^"]+)">/g)).toEqual([
      '<a href="/tips/c.html">',
      '<a href="/news/b.html">',
      '<a href="/news/a.html">'
    ]);
    expect(out.get("category/tips/index.html")).toContain('<a href="/tips/c.html">Charlie</a>');
    expect(out.get("category/tips/index.html")).not.toContain("Alpha");
    expect(news).not.toContain("<!--#collection");
  });

  it("is opt-in per taxonomy, so a site can have series archives and no tag archives", () => {
    const { out } = build({ archives: [{ taxonomy: "series", base: "/series/{term}" }] });
    expect([...out.keys()]).toEqual(["series/green-school/index.html"]);
  });

  it("accepts a trailing slash in the archive base", () => {
    const { out } = build({ archives: [{ taxonomy: "series", base: "/series/{term}/" }] });
    expect([...out.keys()]).toEqual(["series/green-school/index.html"]);
  });

  it("rejects distinct taxonomy terms that collide at one archive path", () => {
    const pb = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: {
          archives: {
            enabled: true,
            settings: { archives: [{ taxonomy: "tags", base: "/tags/{term}" }] }
          }
        }
      }),
      readFile: () => null
    });
    pb?.page("cpp.html", article("C++", { keywords: "C++" }));
    pb?.page("csharp.html", article("C#", { keywords: "C#" }));
    expect(() => pb?.finish()).toThrow(/terms "C\+\+" and "C#" both use the archive slug "c"/);
  });

  it("only lists the pages of the collection it is tied to", () => {
    const { out } = build({
      archives: [{ collection: "tips-only", taxonomy: "category", base: "/c/{term}" }],
      collections: { "tips-only": { where: "category=tips" } }
    });
    expect([...out.keys()].sort()).toEqual(["c/news/index.html", "c/tips/index.html"]);
    expect(out.get("c/news/index.html")).toContain("Charlie");
    expect(out.get("c/news/index.html")).not.toContain("Alpha");
  });

  it("fills a site's own template, and the site's header and footer in the plain one", () => {
    const custom = build({
      archives: [
        { taxonomy: "category", base: "/category/{term}", template: "_templates/mine.html" }
      ],
      files: {
        "_templates/mine.html":
          '<h1>{{archive.title}} ({{archive.count}})</h1><!--#collection source="archive" collection="{{archive.collection}}" taxonomy="{{archive.taxonomy}}" term="{{archive.slug}}" -->[{{title}}]<!--#collection /-->'
      }
    });
    expect(custom.out.get("category/news/index.html")).toBe(
      "<h1>News (3)</h1>[Charlie][Bravo][Alpha]"
    );
    const plain = build({
      archives: [{ taxonomy: "category", base: "/category/{term}" }],
      files: { "_inc/header.html": "<header>H</header>", "_inc/footer.html": "<footer>F</footer>" }
    });
    const page = plain.out.get("category/tips/index.html") ?? "";
    expect(page).toContain('<!--#include virtual="/_inc/header.html" -->');
    expect(page).toContain('<!--#include virtual="/_inc/footer.html" -->');
  });

  it("uses _templates/archive.html when the site has one", () => {
    const { out } = build({
      archives: [{ taxonomy: "category", base: "/category/{term}" }],
      files: { "_templates/archive.html": "<p>{{archive.term}}</p>" }
    });
    expect(out.get("category/tips/index.html")).toBe("<p>Tips</p>");
  });

  it("names a template or collection that is missing", () => {
    expect(() =>
      build({
        archives: [{ taxonomy: "category", base: "/c/{term}", template: "_templates/no.html" }]
      })
    ).toThrow(/Archive template "_templates\/no.html" does not exist/);
    expect(() =>
      build({ archives: [{ collection: "ghost", taxonomy: "category", base: "/c/{term}" }] })
    ).toThrow(/Archive collection "ghost" is not in/);
  });

  it("rejects a template path that escapes _templates", () => {
    const schema = getPlugin("archives")?.settings;
    expect(
      schema?.safeParse({
        archives: [
          {
            taxonomy: "category",
            base: "/category/{term}",
            template: "_templates/../.flagstage/plugins.json"
          }
        ]
      }).success
    ).toBe(false);
  });

  it("declares its pages as claimed, so a crawled archive page is replaced and not lost", () => {
    const plugin = getPlugin("archives");
    const settings = plugin?.settings.parse({
      archives: [{ taxonomy: "category", base: "/category/{term}" }]
    });
    expect(plugin?.hooks.claimedPaths?.({ settings, site: {}, readFile: () => null })).toEqual([
      "category/{section}/index.html"
    ]);
  });

  it("checks the base path", () => {
    const schema = getPlugin("archives")?.settings;
    const ok = (base: string) => schema?.safeParse({ archives: [{ base }] }).success;
    expect(ok("/category/{term}")).toBe(true);
    expect(ok("/category")).toBe(false);
    expect(ok("category/{term}")).toBe(false);
    expect(ok("/a/../{term}")).toBe(false);
    expect(ok("/a?x={term}")).toBe(false);
    expect(
      schema?.safeParse({
        archives: [{ base: "/c/{term}" }, { base: "/c/{term}" }]
      }).success
    ).toBe(false);
  });
});

describe("discovery", () => {
  const archive = (path: string, links: number) => ({
    path,
    url: `https://www.example.test/${path}`,
    html: `<!doctype html><title>x</title><main>${Array.from(
      { length: links },
      (_, n) => `<a href="/news/post-${n}/">Post ${n}</a>`
    ).join("")}</main>`
  });

  it("turns on archives for the taxonomies a crawled site has pages for", () => {
    const found = discoverPlugins({
      importer: "wordpress",
      pages: [
        archive("category/news/index.html", 4),
        archive("category/tips/index.html", 3),
        archive("series/green-school/index.html", 5),
        archive("series/links/index.html", 3),
        archive("tag/putting/index.html", 5)
      ],
      only: ["archives"]
    });
    expect(found.config.plugins.archives).toMatchObject({
      enabled: true,
      settings: {
        archives: [
          { collection: "", taxonomy: "category", base: "/category/{term}" },
          { collection: "", taxonomy: "series", base: "/series/{term}" }
        ]
      }
    });
  });

  it("leaves a site that has no archive pages with none", () => {
    const found = discoverPlugins({
      importer: "public",
      pages: [archive("news/index.html", 5), archive("about/index.html", 4)],
      only: ["archives"]
    });
    expect(found.config.plugins.archives).toBeUndefined();
  });

  it("needs two term pages under a base, and several links on each", () => {
    expect(
      discoverPlugins({
        importer: "public",
        pages: [archive("category/news/index.html", 4)],
        only: ["archives"]
      }).config.plugins.archives
    ).toBeUndefined();
    expect(
      discoverPlugins({
        importer: "public",
        pages: [archive("category/news/index.html", 1), archive("category/tips/index.html", 2)],
        only: ["archives"]
      }).config.plugins.archives
    ).toBeUndefined();
  });
});
