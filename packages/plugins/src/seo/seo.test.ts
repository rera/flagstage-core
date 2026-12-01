import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { runPluginTool } from "../agent";
import { PLUGINS_PATH } from "../config";
import { getPlugin } from "../registry";
import type { PageFacts } from "../types";
import "../index";
import {
  MAX_URLS_PER_SITEMAP,
  PageSeoError,
  SeoSettingsError,
  enhanceHtml,
  readPageSeo,
  robotsFile,
  seoSettingsFrom,
  seoSettingsSchema,
  setPageSeo,
  sitemapFiles,
  type SeoSettings
} from "./index";

const ORIGIN = "https://www.example.com";

const settings = (patch: Record<string, unknown> = {}): SeoSettings =>
  seoSettingsSchema.parse({ origin: ORIGIN, ...patch });

const PARAGRAPH =
  "The harbor opens at six every morning, and the first ferry leaves for the island at seven sharp.";

const bare = (body: string, head = "") =>
  `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;

const metas = (html: string): Map<string, string> => {
  const found = new Map<string, string>();
  for (const tag of html.matchAll(/<meta\s+(name|property)="([^"]+)"\s+content="([^"]*)">/g)) {
    found.set(tag[2] ?? "", tag[3] ?? "");
  }
  return found;
};

const ld = (html: string): Array<Record<string, unknown>> =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1] ?? "{}") as Record<string, unknown>
  );

describe("the defaults a page with no SEO fields gets", () => {
  const page = bare(
    `<header><nav><a href="/">Home</a></nav></header><main><h1>Harbor hours</h1><p>By Sam</p><p>${PARAGRAPH}</p><img src="/img/harbor.jpg" alt="The harbor"></main><footer><p>Copyright notice that is long enough to be mistaken for text.</p></footer>`
  );

  it("fills title, description, Open Graph, Twitter card, and canonical from the page's content", () => {
    const out = enhanceHtml(
      page,
      "visit/hours/index.html",
      settings({ siteName: "Acme Harbor" }),
      "publish"
    );
    expect(out).toContain("<title>Harbor hours</title>");
    const tags = metas(out);
    expect(tags.get("description")).toBe(PARAGRAPH);
    expect(tags.get("og:title")).toBe("Harbor hours");
    expect(tags.get("og:description")).toBe(PARAGRAPH);
    expect(tags.get("og:type")).toBe("website");
    expect(tags.get("og:url")).toBe(`${ORIGIN}/visit/hours/`);
    expect(tags.get("og:site_name")).toBe("Acme Harbor");
    expect(tags.get("og:image")).toBe(`${ORIGIN}/img/harbor.jpg`);
    expect(tags.get("twitter:card")).toBe("summary_large_image");
    expect(tags.get("twitter:title")).toBe("Harbor hours");
    expect(tags.get("twitter:image")).toBe(`${ORIGIN}/img/harbor.jpg`);
    expect(out).toContain(`<link rel="canonical" href="${ORIGIN}/visit/hours/">`);
  });

  it("takes the description from the content, not the byline, the navigation, or the footer", () => {
    const out = enhanceHtml(page, "index.html", settings(), "publish");
    expect(metas(out).get("description")).toBe(PARAGRAPH);
  });

  it("cuts a long description at a word, under 160 characters", () => {
    const long = `${"Lanterns line the quay at dusk. ".repeat(12)}`;
    const out = enhanceHtml(
      bare(`<h1>Quay</h1><p>${long}</p>`),
      "quay.html",
      settings(),
      "publish"
    );
    const description = metas(out).get("description") ?? "";
    expect(description.length).toBeLessThanOrEqual(155);
    expect(description.endsWith("\u2026")).toBe(true);
    expect(description).not.toMatch(/\s\u2026$/);
  });

  it("falls back to the first heading, then the page's address, for a title", () => {
    expect(enhanceHtml(bare("<h1>Tides</h1>"), "tides.html", settings(), "publish")).toContain(
      "<title>Tides</title>"
    );
    expect(
      enhanceHtml(bare("<p>x</p>"), "tide-tables/index.html", settings(), "publish")
    ).toContain("<title>Tide Tables</title>");
    expect(
      enhanceHtml(bare("<p>x</p>"), "index.html", settings({ siteName: "Acme Harbor" }), "publish")
    ).toContain("<title>Acme Harbor</title>");
  });

  it("fills an empty <title> and keeps its attributes", () => {
    const out = enhanceHtml(
      bare("<h1>Tides</h1>", '<title data-x="1"> </title>'),
      "tides.html",
      settings(),
      "publish"
    );
    expect(out).toContain('<title data-x="1">Tides</title>');
    expect(out.match(/<title/g)).toHaveLength(1);
  });

  it("takes a <title> only from the head, and does not read a dollar sign as a pattern", () => {
    const svg = bare("<svg><title>Icon</title></svg><h1>Tides $& more</h1>");
    const out = enhanceHtml(svg, "tides.html", settings(), "publish");
    expect(out).toContain("<title>Tides $&amp; more</title>");
    expect(out).toContain("<svg><title>Icon</title></svg>");
    const empty = enhanceHtml(
      bare("<h1>Cost $1 each</h1>", "<title></title>"),
      "cost.html",
      settings(),
      "publish"
    );
    expect(empty).toContain("<title>Cost $1 each</title>");
  });

  it("uses the site's share image when the page has none, and a plain card without any image", () => {
    const withDefault = enhanceHtml(
      bare("<h1>A</h1>"),
      "a.html",
      settings({ defaultImage: "/img/share.png", twitterSite: "@acmeharbor" }),
      "publish"
    );
    expect(metas(withDefault).get("og:image")).toBe(`${ORIGIN}/img/share.png`);
    expect(metas(withDefault).get("twitter:site")).toBe("@acmeharbor");
    const without = metas(enhanceHtml(bare("<h1>A</h1>"), "a.html", settings(), "publish"));
    expect(without.has("og:image")).toBe(false);
    expect(without.get("twitter:card")).toBe("summary");
  });

  it("prefers the site's share image to a page's first content image only when asked, and never to the page's own", () => {
    const body = '<h1>A</h1><main><img src="/img/own.jpg" alt=""></main>';
    const image = (extra: Record<string, unknown>, html = bare(body)) =>
      metas(
        enhanceHtml(
          html,
          "a.html",
          settings({ defaultImage: "/img/share.png", ...extra }),
          "publish"
        )
      ).get("og:image");
    expect(image({})).toBe(`${ORIGIN}/img/own.jpg`);
    expect(image({ preferDefaultImage: true })).toBe(`${ORIGIN}/img/share.png`);
    expect(
      image(
        { preferDefaultImage: true },
        bare(body, '<meta property="og:image" content="https://cdn.example.net/page.png">')
      )
    ).toBe("https://cdn.example.net/page.png");
    expect(
      metas(
        enhanceHtml(bare(body), "a.html", settings({ preferDefaultImage: true }), "publish")
      ).get("og:image")
    ).toBe(`${ORIGIN}/img/own.jpg`);
  });

  it("adds structured data: WebSite on the home page, BreadcrumbList below it", () => {
    const home = ld(enhanceHtml(bare("<h1>Acme Harbor</h1>"), "index.html", settings(), "publish"));
    expect(home).toEqual([
      expect.objectContaining({ "@type": "WebSite", name: "Acme Harbor", url: `${ORIGIN}/` })
    ]);
    const inner = ld(
      enhanceHtml(bare("<h1>Hours</h1>"), "visit/hours/index.html", settings(), "publish")
    );
    expect(inner.map((block) => block["@type"])).toEqual(["BreadcrumbList"]);
  });

  it("adds no canonical or absolute address without the live address, and still fills the rest", () => {
    const out = enhanceHtml(page, "index.html", seoSettingsSchema.parse({}), "publish");
    expect(out).not.toContain("canonical");
    expect(metas(out).has("og:url")).toBe(false);
    expect(metas(out).has("og:image")).toBe(false);
    expect(metas(out).get("twitter:card")).toBe("summary");
    expect(metas(out).get("og:title")).toBe("Harbor hours");
  });

  it("builds the same way for a site with no entry in its plugin config", () => {
    const build = PluginBuild.create({ configText: null, readFile: () => null });
    expect(build).not.toBeNull();
    const out = build?.page("about/index.html", page) ?? "";
    expect(out).toContain("<title>Harbor hours</title>");
    expect(out).toContain('name="description"');
  });

  it("is turned off by enabled: false, and can be limited to the tags a site wants", () => {
    const off = JSON.stringify({ version: 1, plugins: { seo: { enabled: false } } });
    expect(PluginBuild.create({ configText: off, readFile: () => null })).toBeNull();
    const out = enhanceHtml(page, "index.html", settings({ metaTags: false }), "publish");
    expect(out).not.toContain("og:title");
    expect(out).not.toContain("<title>");
  });
});

describe("the head a page's defaults go in", () => {
  const body = "<h1>Harbor hours</h1><p>" + PARAGRAPH + "</p>";

  it("is the real head, past a </head> in a comment, script, or string", () => {
    for (const [open, before, close] of [
      ["<head>", "<!-- once </head> -->", "</head>"],
      ["<head>", "<script>var h = '</head>';</script>", "</head>"],
      ["<head>", '<meta name="note" content="</head>">', "</head>"],
      ["<HEAD>", "<!-- </HEAD> -->", "</HEAD>"]
    ] as const) {
      const out = enhanceHtml(
        `<!doctype html><html>${open}${before}${close}<body>${body}</body></html>`,
        "hours.html",
        settings(),
        "publish"
      );
      const realEnd = out.indexOf("<body>") - close.length;
      expect(out.slice(realEnd, realEnd + close.length)).toBe(close);
      const head = out.slice(0, realEnd);
      expect(head.startsWith(`<!doctype html><html>${open}${before}`)).toBe(true);
      expect(head).toContain("<title>Harbor hours</title>");
      expect(head).toContain('<link rel="canonical"');
      expect(out.indexOf("<title>")).toBeGreaterThan(out.indexOf(before) + before.length - 1);
    }
  });

  it("is the head even when it was never closed", () => {
    const out = enhanceHtml(
      `<html><head><meta charset="utf-8"><body>${body}</body></html>`,
      "hours.html",
      settings(),
      "publish"
    );
    expect(out.indexOf("<title>Harbor hours</title>")).toBeLessThan(out.indexOf("<body>"));
    expect(out.indexOf("<title>")).toBeGreaterThan(out.indexOf("<head>"));
  });

  it("keeps the author's title when a stray element closed the head early", () => {
    const html =
      '<head><meta charset="utf-8"><div id="fb-root"></div><title>Author Title</title></head><body><h1>Generated Heading</h1></body>';
    for (const mode of ["publish", "import"] as const) {
      const out = enhanceHtml(html, "hours.html", settings(), mode);
      expect(out.match(/<title/g)).toHaveLength(1);
      expect(out).toContain("<title>Author Title</title>");
      expect(metas(out).get("og:title")).toBe("Author Title");
      expect(out).not.toContain("Generated Heading</title>");
      expect(out.indexOf('<meta property="og:title"')).toBeLessThan(out.indexOf("<div"));
    }
  });

  it("fills an empty title or description that sits past a stray element in the head", () => {
    const html =
      '<head><meta charset="utf-8"><div id="fb-root"></div><title></title><meta name="description" content=""></head><body><h1>Generated Heading</h1><p>' +
      PARAGRAPH +
      "</p></body>";
    const out = enhanceHtml(html, "hours.html", settings(), "publish");
    expect(out.match(/<title/g)).toHaveLength(1);
    expect(out).toContain("<title>Generated Heading</title>");
    expect(out.match(/name="description"/g)).toHaveLength(1);
    expect(metas(out).get("description")).toBe(PARAGRAPH);
  });

  it("reads a shared head file's title when a stray element precedes the include", () => {
    const html =
      '<head><div id="fb-root"></div><!--#include virtual="/_inc/head.html" --></head><body><h1>Generated Heading</h1></body>';
    const out = enhanceHtml(html, "hours.html", settings(), "import", (virtual) =>
      virtual === "/_inc/head.html" ? "<title>Shared Title</title>" : null
    );
    expect(out).not.toContain("<title>");
    expect(metas(out).get("og:title")).toBe("Shared Title");
  });

  it("is absent from a page with no head, which is left as it is", () => {
    for (const html of [`<main>${body}</main>`, `<body><!-- <head></head> -->${body}</body>`]) {
      expect(enhanceHtml(html, "hours.html", settings(), "publish")).toBe(html);
    }
  });

  it("leaves a fake </head> in an attribute out of the page's content", () => {
    const fake =
      '<meta name="note" content="</head><p>A fake paragraph, long enough to be taken for the page summary.</p>">';
    const out = enhanceHtml(
      `<head>${fake}<title>Hours</title></head><body>${body}</body>`,
      "hours.html",
      settings(),
      "publish"
    );
    expect(out).toContain(`<meta name="description" content="${PARAGRAPH}">`);
  });
});

describe("the sitemap and canonical addresses", () => {
  const page = (url: string, canonical: string): PageFacts =>
    ({
      path: `${url.replace(/^\/|\/$/g, "")}/index.html`,
      url,
      title: "",
      description: "",
      date: "",
      section: "",
      tags: [],
      image: "",
      fields: { seo: { noindex: false, canonical, types: [], kind: "", lang: "", modified: "" } }
    }) as unknown as PageFacts;
  const locs = (pages: PageFacts[], patch: Record<string, unknown> = {}): string[] => {
    const { files } = sitemapFiles({ pages }, settings({ news: false, ...patch }), 0);
    return [...String(files[0]?.body).matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1] ?? "");
  };

  it("lists a page whose canonical says http when the site is https", () => {
    expect(
      locs([
        page("/a/", "http://www.example.com/a/"),
        page("/b/", "https://www.example.com/b/"),
        page("/c/", "/c/"),
        page("/d/", "")
      ])
    ).toEqual([`${ORIGIN}/a/`, `${ORIGIN}/b/`, `${ORIGIN}/c/`, `${ORIGIN}/d/`]);
  });

  it("lists a page whose canonical is the other scheme, in either direction", () => {
    const http = { origin: "http://www.example.com" };
    expect(locs([page("/a/", "https://www.example.com/a/")], http)).toEqual([
      "http://www.example.com/a/"
    ]);
  });

  it("leaves out a page whose canonical is not a web address", () => {
    expect(
      locs([
        page("/a/", "ftp://www.example.com/a/"),
        page("/b/", "mailto:team@example.com"),
        page("/c/", "javascript:void(0)")
      ])
    ).toEqual([]);
  });

  it("still leaves out a page whose canonical is another host or another page", () => {
    expect(
      locs([
        page("/a/", "http://other.example/a/"),
        page("/b/", "https://www.example.com/elsewhere/"),
        page("/c/", "http://www.example.com/elsewhere/"),
        page("/d/", "http://www.example.com:8080/d/")
      ])
    ).toEqual([]);
  });
});

describe("what a page already says is never changed", () => {
  const own = bare(
    "<h1>Visible heading</h1><p>Body text that would make a perfectly good description of the page.</p>",
    [
      "<title>Our own title</title>",
      '<meta name="description" content="Our own description">',
      '<meta property="og:title" content="Share title">',
      '<meta property="og:image" content="/img/own.jpg">',
      '<meta name="twitter:card" content="summary">',
      '<link rel="canonical" href="https://other.example/page">',
      '<script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[]}</script>'
    ].join("\n")
  );

  it("keeps its title, description, share tags, canonical, and structured data", () => {
    const out = enhanceHtml(own, "a/index.html", settings(), "publish");
    expect(out.match(/<title>/g)).toHaveLength(1);
    expect(out).toContain("<title>Our own title</title>");
    expect(out.match(/name="description"/g)).toHaveLength(1);
    expect(out).toContain('content="Our own description"');
    expect(out.match(/property="og:title"/g)).toHaveLength(1);
    expect(out).toContain('content="Share title"');
    expect(out.match(/rel="canonical"/g)).toHaveLength(1);
    expect(out).toContain("https://other.example/page");
    expect(out.match(/twitter:card/g)).toHaveLength(1);
    expect(ld(out)).toHaveLength(1);
    expect(metas(out).get("og:description")).toBe("Our own description");
    expect(metas(out).get("twitter:image")).toBe(`${ORIGIN}/img/own.jpg`);
  });

  it("reads a tag whose quoted value holds a >, and does not add a second one", () => {
    const page = bare(
      `<h1>Prices</h1><p>${PARAGRAPH}</p>`,
      '<title>Prices</title><meta name="description" content="Tours > $10 every day"><link href="/p?a>b" rel="canonical">'
    );
    for (const mode of ["import", "publish"] as const) {
      const out = enhanceHtml(page, "prices/index.html", settings(), mode);
      expect(out.match(/name="description"/g)).toHaveLength(1);
      expect(out.match(/rel="canonical"/g)).toHaveLength(1);
      expect(metas(out).get("og:description")).toBe("Tours &gt; $10 every day");
    }
  });

  it("fills an empty tag where it is instead of adding a second one", () => {
    const page = bare(
      `<h1>Harbor hours</h1><p>${PARAGRAPH}</p>`,
      '<title>Harbor hours</title><meta name="description" content=""><meta property="og:title" content=" ">'
    );
    for (const mode of ["import", "publish"] as const) {
      const out = enhanceHtml(page, "visit/index.html", settings(), mode);
      expect(out.match(/name="description"/g)).toHaveLength(1);
      expect(out.match(/property="og:title"/g)).toHaveLength(1);
      expect(metas(out).get("description")).toBe(PARAGRAPH);
      expect(metas(out).get("og:title")).toBe("Harbor hours");
      expect(enhanceHtml(out, "visit/index.html", settings(), mode)).toBe(out);
    }
  });

  it("changes nothing when run again on its own output", () => {
    const first = enhanceHtml(own, "a/index.html", settings(), "publish");
    expect(enhanceHtml(first, "a/index.html", settings(), "publish")).toBe(first);
    const fresh = enhanceHtml(
      bare("<h1>Fresh</h1><p>" + PARAGRAPH + "</p>"),
      "b/index.html",
      settings(),
      "publish"
    );
    expect(enhanceHtml(fresh, "b/index.html", settings(), "publish")).toBe(fresh);
  });

  it("leaves noindex pages, error pages, templates, and pages without a head alone beyond a title and description", () => {
    const hidden = bare("<h1>Hidden</h1>", '<meta name="robots" content="noindex">');
    const out = enhanceHtml(hidden, "hidden/index.html", settings(), "publish");
    expect(out).not.toContain("canonical");
    expect(out).not.toContain("og:");
    expect(out).not.toContain("ld+json");
    expect(out).toContain("<title>Hidden</title>");
    expect(enhanceHtml(hidden, "404.html", settings(), "publish")).toBe(hidden);
    const template = bare("<h1>{{title}}</h1><p>{{body}} {{body}} {{body}} {{body}} {{body}}</p>");
    expect(enhanceHtml(template, "_templates/list.html", settings(), "publish")).toBe(template);
    expect(enhanceHtml("<p>fragment</p>", "frag.html", settings(), "publish")).toBe(
      "<p>fragment</p>"
    );
    const placeholders = enhanceHtml(
      bare("<h1>Item</h1><p>{{body}} is shown here with enough words to pass for text.</p>"),
      "item.html",
      settings(),
      "publish"
    );
    expect(placeholders).not.toContain('name="description"');
  });
});

describe("the import step's share of the work", () => {
  const source = bare(
    `<h1>Harbor hours</h1><p>${PARAGRAPH}</p><img src="/img/harbor.jpg" alt="The harbor">`
  );

  it("adds only what the page says about itself, not anything that depends on the site's address", () => {
    const out = enhanceHtml(
      source,
      "visit/index.html",
      settings({ siteName: "Acme Harbor" }),
      "import"
    );
    const tags = metas(out);
    expect(out).toContain("<title>Harbor hours</title>");
    expect([...tags.keys()].sort()).toEqual([
      "description",
      "og:description",
      "og:title",
      "og:type"
    ]);
    expect(out).not.toContain("canonical");
    expect(out).not.toContain("ld+json");
  });

  it("leaves a page that is complete exactly as it is", () => {
    const done = bare(
      "<h1>A</h1>",
      '<title>A</title><meta name="description" content="d"><meta property="og:title" content="A"><meta property="og:description" content="d"><meta property="og:type" content="article">'
    );
    expect(enhanceHtml(done, "a.html", settings(), "import")).toBe(done);
  });

  it("adds nothing while the head holds an include, because the tags it stands for are not visible", () => {
    const shared = bare(
      "<h1>Harbor hours</h1><p>" + PARAGRAPH + "</p>",
      '<!--#include virtual="/_inc/head-meta.html" -->'
    );
    expect(enhanceHtml(shared, "visit/index.html", settings(), "import")).toBe(shared);
    const published = enhanceHtml(
      shared.replace(/<!--#include[^>]*-->/, '<meta name="description" content="Shared">'),
      "visit/index.html",
      settings(),
      "publish"
    );
    expect(published.match(/name="description"/g)).toHaveLength(1);
  });

  it("reads through a head include it can open, and adds only what neither the page nor the include has", () => {
    const shared = bare(
      "<h1>Harbor hours</h1><p>" + PARAGRAPH + "</p>",
      '<!--#include virtual="/_inc/site-head.html" -->'
    );
    const files = new Map([
      [
        "/_inc/site-head.html",
        '<meta name="description" content="Shared"><meta property="og:type" content="website">'
      ]
    ]);
    const out = enhanceHtml(
      shared,
      "visit/index.html",
      settings(),
      "import",
      (virtual) => files.get(virtual) ?? null
    );
    expect(out).toContain('<!--#include virtual="/_inc/site-head.html" -->');
    expect(out).not.toContain('name="description"');
    expect(out).not.toContain("og:type");
    expect(out).toContain('<meta property="og:title" content="Harbor hours">');
    expect(out).toContain("<title>Harbor hours</title>");
    expect(
      enhanceHtml(out, "visit/index.html", settings(), "import", (v) => files.get(v) ?? null)
    ).toBe(out);
    expect(enhanceHtml(shared, "visit/index.html", settings(), "import", () => null)).toBe(shared);
  });

  it("does not repeat in the publish what it already put in the source", () => {
    const imported = enhanceHtml(source, "visit/index.html", settings(), "import");
    const published = enhanceHtml(imported, "visit/index.html", settings(), "publish");
    expect(published.match(/name="description"/g)).toHaveLength(1);
    expect(published.match(/property="og:title"/g)).toHaveLength(1);
    expect(published.match(/<title>/g)).toHaveLength(1);
    expect(published).toContain('rel="canonical"');
  });
});

describe("settings", () => {
  it("accepts every setting an earlier SEO entry could hold, with the same meaning", () => {
    const earlier = {
      origin: ORIGIN,
      productionHosts: ["www.example.com"],
      noindexOtherHosts: true,
      canonical: true,
      structuredData: true,
      breadcrumbs: true,
      siteName: "Acme Harbor",
      schemas: [{ match: "/events/*", type: "Event" }],
      groupBy: "path",
      news: true,
      newsMaxAgeDays: 2,
      disallow: ["/admin"]
    };
    const parsed = seoSettingsSchema.parse(earlier);
    expect(parsed).toMatchObject(earlier);
    expect(parsed.metaTags).toBe(true);
    expect(parsed.robots).toEqual([]);
  });

  it("is on for a site with no entry, and off with enabled: false", () => {
    expect(seoSettingsFrom(null)).toMatchObject({ origin: "", groupBy: "auto", metaTags: true });
    const entry = (value: object) => JSON.stringify({ version: 1, plugins: { seo: value } });
    expect(seoSettingsFrom(entry({ enabled: true, settings: { origin: ORIGIN } }))?.origin).toBe(
      ORIGIN
    );
    expect(seoSettingsFrom(entry({ enabled: false }))).toBeNull();
    expect(() => seoSettingsFrom(entry({ settings: { origin: "nope" } }))).toThrow(
      SeoSettingsError
    );
  });

  it("checks the new fields", () => {
    const ok = (value: Record<string, unknown>) => seoSettingsSchema.safeParse(value).success;
    expect(ok({ twitterSite: "@acme" })).toBe(true);
    expect(ok({ twitterSite: "acme" })).toBe(false);
    expect(ok({ defaultImage: "/img/share.png" })).toBe(true);
    expect(ok({ defaultImage: "share.png" })).toBe(false);
    expect(ok({ groupBy: "section" })).toBe(true);
    expect(ok({ groupBy: "weekly" })).toBe(false);
  });

  it("is registered as a plugin that is on by default and has the same id", () => {
    const plugin = getPlugin("seo");
    expect(plugin?.defaultEnabled).toBe(true);
    expect(plugin?.settings).toBe(seoSettingsSchema);
  });
});

describe("robots.txt", () => {
  it("is written from the editor's lines, with the sitemap added", () => {
    const file = robotsFile(
      settings({
        robots: ["User-agent: *", "Disallow: /private", "User-agent: BadBot", "Disallow: /"]
      }),
      []
    );
    expect(file.body).toBe(
      `User-agent: *\nDisallow: /private\n\nUser-agent: BadBot\nDisallow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`
    );
  });

  it("keeps a Sitemap line the editor wrote, and does not add a second", () => {
    const file = robotsFile(
      settings({
        robots: ["User-agent: *", "Allow: /", "Sitemap: https://cdn.example.com/map.xml"]
      }),
      []
    );
    expect(String(file.body).match(/Sitemap:/g)).toHaveLength(1);
  });

  it("is generated from the disallowed paths when there are no lines, and names the news sitemap", () => {
    const file = robotsFile(settings({ disallow: ["/admin"] }), ["news-sitemap.xml"]);
    expect(file.body).toBe(
      `User-agent: *\nDisallow: /admin\n\nSitemap: ${ORIGIN}/sitemap.xml\nSitemap: ${ORIGIN}/news-sitemap.xml\n`
    );
  });

  it("is built for a site that said something, and a file in the site wins", () => {
    const plugin = getPlugin("seo")!;
    const generate = (value: Record<string, unknown>, readFile: (path: string) => string | null) =>
      plugin.hooks.generate?.({
        settings: plugin.settings.parse(value),
        site: {},
        index: { pages: [] },
        changed: { all: true, paths: new Set() },
        readFile
      }) ?? [];
    expect(generate({}, () => null)).toEqual([]);
    expect(
      generate({ robots: ["User-agent: *", "Disallow: /x"] }, () => null).map((f) => f.path)
    ).toEqual(["robots.txt"]);
    expect(
      generate({ origin: ORIGIN }, (path) => (path === "robots.txt" ? "own" : null)).map(
        (f) => f.path
      )
    ).toEqual(["sitemap.xml"]);
  });
});

function synthetic(count: number, prefix = "p", section = ""): PageFacts[] {
  return Array.from({ length: count }, (_, i) => ({
    path: `${prefix}/${i}.html`,
    url: `/${prefix}/${i}.html`,
    title: "",
    description: "",
    date: "",
    section,
    tags: [],
    image: "",
    fields: {}
  })) as unknown as PageFacts[];
}

const locsOf = (xml: string): number => (xml.match(/<loc>/g) ?? []).length;

describe("sitemaps at scale", () => {
  it("writes 20,000 pages as one sitemap.xml, listing each once", () => {
    const started = performance.now();
    const { files } = sitemapFiles({ pages: synthetic(20_000) }, settings({ news: false }), 0);
    expect(files.map((file) => file.path)).toEqual(["sitemap.xml"]);
    const body = String(files[0]?.body);
    expect(body).toContain("<urlset");
    expect(locsOf(body)).toBe(20_000);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("becomes an index above 50,000 pages, with every file at or under the limit", () => {
    const pages = [...synthetic(60_000, "a"), ...synthetic(45_000, "b")];
    const { files } = sitemapFiles({ pages }, settings({ news: false }), 0);
    const index = String(files.find((file) => file.path === "sitemap.xml")?.body);
    expect(index).toContain("<sitemapindex");
    expect(files.map((file) => file.path)).toEqual([
      "sitemap.xml",
      "sitemap-a.xml",
      "sitemap-a-2.xml",
      "sitemap-b.xml"
    ]);
    expect(locsOf(index)).toBe(3);
    const counts = files.slice(1).map((file) => locsOf(String(file.body)));
    expect(counts).toEqual([MAX_URLS_PER_SITEMAP, 10_000, 45_000]);
  });

  it("splits a file that would pass the size limit, even under the URL limit", () => {
    const { files } = sitemapFiles(
      { pages: synthetic(1_000) },
      settings({ news: false, groupBy: "path" }),
      0,
      { urls: MAX_URLS_PER_SITEMAP, bytes: 20_000 }
    );
    expect(files.length).toBeGreaterThan(3);
    for (const file of files.slice(1)) {
      expect(Buffer.byteLength(String(file.body))).toBeLessThan(21_000);
    }
    const total = files.slice(1).reduce((sum, file) => sum + locsOf(String(file.body)), 0);
    expect(total).toBe(1_000);
  });

  it("lists pages whether a site sets groupBy or leaves it", () => {
    const pages = synthetic(300, "docs");
    for (const groupBy of ["auto", "path", "section"] as const) {
      const { files } = sitemapFiles({ pages }, settings({ news: false, groupBy }), 0);
      const total = files
        .filter((file) => file.path !== "sitemap.xml" || groupBy === "auto")
        .reduce((sum, file) => sum + locsOf(String(file.body)), 0);
      expect(total).toBe(300);
    }
  });

  it("runs a 20,000-page build through the plugin: every page transformed, one sitemap, no page kept", () => {
    const build = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: { seo: { settings: { origin: ORIGIN } } }
      }),
      readFile: () => null
    });
    const started = performance.now();
    for (let i = 0; i < 20_000; i += 1) {
      const out = build?.page(
        `guide/${i % 40}/page-${i}.html`,
        bare(`<h1>Guide ${i}</h1><p>${PARAGRAPH} Entry ${i}.</p>`)
      );
      if (i % 5_000 === 0) expect(out).toContain(`<link rel="canonical" href="${ORIGIN}/guide/`);
    }
    const files = new Map((build?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    expect(locsOf(files.get("sitemap.xml") ?? "")).toBe(20_000);
    expect(files.get("robots.txt")).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    expect(performance.now() - started).toBeLessThan(30_000);
  });
});

describe("a page's own SEO", () => {
  const page = bare("<h1>Hours</h1><p>" + PARAGRAPH + "</p>", "<title>Hours</title>");

  it("sets the title, description, image, and canonical as tags in the page", () => {
    const out = setPageSeo(page, {
      title: "Harbor hours & ferries",
      description: "When the ferries run.",
      image: "/img/ferry.jpg",
      canonical: "https://www.example.com/hours/"
    });
    expect(out).toContain("<title>Harbor hours &amp; ferries</title>");
    const tags = metas(out);
    expect(tags.get("description")).toBe("When the ferries run.");
    expect(tags.get("og:title")).toBe("Harbor hours &amp; ferries");
    expect(tags.get("og:description")).toBe("When the ferries run.");
    expect(tags.get("og:image")).toBe("/img/ferry.jpg");
    expect(out).toContain('<link rel="canonical" href="https://www.example.com/hours/">');
    expect(enhanceHtml(out, "hours.html", settings(), "publish")).toContain(
      "<title>Harbor hours &amp; ferries</title>"
    );
  });

  it("replaces a tag once and clears one with an empty string", () => {
    const set = setPageSeo(page, { description: "One", noindex: true });
    const again = setPageSeo(set, { description: "Two" });
    expect(again.match(/name="description"/g)).toHaveLength(1);
    expect(again).toContain('content="Two"');
    expect(again).toContain('<meta name="robots" content="noindex">');
    const cleared = setPageSeo(again, { description: "", noindex: false });
    expect(cleared).not.toContain('name="description"');
    expect(cleared).not.toContain("noindex");
  });

  it("replaces a whole tag whose quoted value holds a >", () => {
    const own = bare(
      "<h1>Prices</h1>",
      '<title>Prices</title><meta name="description" content="Tours > $10"><link href="/p?a>b" rel="canonical">'
    );
    const set = setPageSeo(own, { description: "Tours from ten dollars", canonical: "/prices/" });
    expect(set).toContain(
      '<head><title>Prices</title><meta name="description" content="Tours from ten dollars"><link rel="canonical" href="/prices/"><meta property="og:description"'
    );
    expect(set.match(/rel="canonical"/g)).toHaveLength(1);
  });

  it("refuses an empty title, a relative image, and a page with no head", () => {
    expect(() => setPageSeo(page, { title: " " })).toThrow(PageSeoError);
    expect(() => setPageSeo(page, { image: "ferry.jpg" })).toThrow(PageSeoError);
    expect(() => setPageSeo("<p>no head</p>", { title: "x" })).toThrow(PageSeoError);
  });

  it("puts its tags at the head's real end, past a </head> in a comment, script, or string", () => {
    const body = "<h1>Hours</h1><p>" + PARAGRAPH + "</p>";
    for (const [open, before, close] of [
      ["<head>", "<!-- old </head> --><title>Hours</title>", "</head>"],
      ["<head>", "<script>var h = '</head>';</script><title>Hours</title>", "</head>"],
      ["<head>", '<meta name="note" content="</head>"><title>Hours</title>', "</head>"],
      ["<HEAD>", "<TITLE>Hours</TITLE>", "</HEAD>"]
    ] as const) {
      const out = setPageSeo(`${open}${before}${close}<body>${body}</body>`, {
        description: "When the ferries run.",
        canonical: "/hours/",
        noindex: true
      });
      const end = out.indexOf(close, out.indexOf('<meta name="robots"'));
      const head = out.slice(0, end);
      expect(head.startsWith(`${open}${before}`)).toBe(true);
      expect(head).toContain('<meta name="description" content="When the ferries run.">');
      expect(head).toContain('<link rel="canonical" href="/hours/">');
      expect(head).toContain('<meta name="robots" content="noindex">');
      expect(out.slice(end)).toBe(`${close}<body>${body}</body>`);
    }
  });

  it("puts a new title at the head's real end, not in a comment", () => {
    expect(setPageSeo("<head><!-- </head> --></head><body></body>", { title: "Hours" })).toBe(
      '<head><!-- </head> --><title>Hours</title>\n<meta property="og:title" content="Hours">\n</head><body></body>'
    );
  });

  it("is read with the defaults filled in", () => {
    const view = readPageSeo(
      bare("<h1>Docks</h1><p>" + PARAGRAPH + "</p>"),
      "docks.html",
      settings()
    );
    expect(view).toEqual({
      title: "Docks",
      description: PARAGRAPH,
      image: "",
      canonical: `${ORIGIN}/docks.html`,
      noindex: false
    });
  });

  it("is offered to the editor as tools that write the page", () => {
    const files = new Map<string, string>([
      ["hours.html", page],
      [PLUGINS_PATH, JSON.stringify({ version: 1, plugins: {} })]
    ]);
    const io = {
      read: (path: string) => files.get(path) ?? null,
      write: (path: string, text: string) => void files.set(path, text),
      list: () => [...files.keys()]
    };
    const set = runPluginTool(
      "seo_set_page",
      { path: "hours.html", description: "When the ferries run.", noindex: true },
      io
    );
    expect(set?.error).toBeUndefined();
    expect(set?.files).toEqual(["hours.html"]);
    expect(files.get("hours.html")).toContain('content="When the ferries run."');
    const get = runPluginTool("seo_get_page", { path: "hours.html" }, io);
    expect(get?.body).toMatchObject({ path: "hours.html", noindex: true, title: "Hours" });
    expect(runPluginTool("seo_set_page", { path: "hours.html" }, io)?.error).toMatch(
      /at least one/
    );
    expect(runPluginTool("seo_set_page", { path: "../x.html", title: "x" }, io)?.error).toMatch(
      /path/
    );
    expect(runPluginTool("seo_set_page", { path: "none.html", title: "x" }, io)?.error).toMatch(
      /no page/
    );
  });

  it("has no editor tools when SEO is off for the site", () => {
    const off = JSON.stringify({ version: 1, plugins: { seo: { enabled: false } } });
    const io = {
      read: (path: string) => (path === PLUGINS_PATH ? off : null),
      write: () => {},
      list: () => []
    };
    expect(runPluginTool("seo_get_page", { path: "a.html" }, io)).toBeNull();
  });
});
