import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import { edgeHeaders } from "../edge";
import { getPlugin } from "../registry";
import { describeSettings } from "../settings-form";
import "../index";

const ORIGIN = "https://www.example.com";

const config = (settings: Record<string, unknown>) =>
  JSON.stringify({ version: 1, plugins: { seo: { enabled: true, settings } } });

const doc = (head: string, body = "<h1>Hi</h1>") =>
  `<!doctype html><html lang="en"><head><title>T</title>${head}</head><body>${body}</body></html>`;

const article = (title: string, date: string, extra = "") =>
  doc(
    `<meta property="og:type" content="article"><meta property="article:published_time" content="${date}"><meta property="article:section" content="Gardening"><meta property="og:image" content="/img/${title}.jpg"><meta name="description" content="About ${title}">${extra}`,
    `<h1>${title}</h1>`
  ).replace("<title>T</title>", `<title>${title}</title>`);

type Built = {
  pages: Map<string, string>;
  files: Map<string, string>;
  rules: Array<Record<string, unknown>>;
};

function build(
  settings: Record<string, unknown>,
  pages: Record<string, string>,
  source: Record<string, string> = {}
): Built {
  const pb = PluginBuild.create({
    configText: config(settings),
    readFile: (path) => source[path] ?? null
  });
  const out = new Map<string, string>();
  for (const [path, html] of Object.entries(pages)) out.set(path, pb?.page(path, html) ?? html);
  const files = new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
  const edge = files.get("_flagstage/edge.json");
  return { pages: out, files, rules: edge ? JSON.parse(edge).rules : [] };
}

function ldBlocks(html: string): Array<Record<string, unknown>> {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1] ?? "{}")
  );
}

function locs(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1] ?? "");
}

const today = new Date();
const iso = (daysAgo: number) => new Date(today.getTime() - daysAgo * 86_400_000).toISOString();

describe("settings", () => {
  const schema = () => getPlugin("seo")!.settings;

  it("needs nothing to start with, and is drawn as a form", () => {
    expect(schema().parse({})).toMatchObject({ origin: "", noindexOtherHosts: true });
    const names = describeSettings(schema()).map((field) => field.name);
    expect(names).toEqual(expect.arrayContaining(["origin", "productionHosts", "schemas"]));
  });

  it("checks the origin, the hosts, and the schema patterns", () => {
    const ok = (value: Record<string, unknown>) => schema().safeParse(value).success;
    expect(ok({ origin: ORIGIN })).toBe(true);
    expect(ok({ origin: `${ORIGIN}/news` })).toBe(false);
    expect(ok({ origin: "www.example.com" })).toBe(false);
    expect(ok({ productionHosts: ["www.example.com", "example.com"] })).toBe(true);
    expect(ok({ productionHosts: ["https://example.com"] })).toBe(false);
    expect(ok({ schemas: [{ match: "/events/*", type: "Event" }] })).toBe(true);
    expect(ok({ schemas: [{ match: "events/*", type: "Event" }] })).toBe(false);
    expect(ok({ schemas: [{ match: "/*/*/*/*/x", type: "Event" }] })).toBe(false);
  });
});

describe("sitemaps", () => {
  const pages = {
    "index.html": doc(""),
    "story/one/index.html": article("One", iso(0)),
    "story/two/index.html": article("Two", "2026-01-02T10:00:00Z"),
    "events/open/index.html": doc("", "<h1>Open</h1>"),
    "hidden/index.html": doc('<meta name="robots" content="noindex,follow">'),
    "moved/index.html": doc(`<link rel="canonical" href="${ORIGIN}/story/one/">`),
    "self/index.html": doc(`<link rel="canonical" href="${ORIGIN}/self/">`),
    "404.html": doc("", "<h1>Not found</h1>")
  };

  it("lists only pages that can be indexed, in one sitemap by default", () => {
    const { files } = build({ origin: ORIGIN, news: false }, pages);
    const urls = locs(files.get("sitemap.xml") ?? "");
    expect(urls).toEqual([
      `${ORIGIN}/events/open/`,
      `${ORIGIN}/`,
      `${ORIGIN}/self/`,
      `${ORIGIN}/story/one/`,
      `${ORIGIN}/story/two/`
    ]);
    expect(files.get("sitemap.xml")).toContain("<urlset");
    expect([...files.keys()].filter((path) => path.startsWith("sitemap-"))).toEqual([]);
  });

  it("can write one sitemap per first path segment under an index", () => {
    const { files } = build({ origin: ORIGIN, groupBy: "path", news: false }, pages);
    expect(locs(files.get("sitemap.xml") ?? "")).toEqual([
      `${ORIGIN}/sitemap-events.xml`,
      `${ORIGIN}/sitemap-pages.xml`,
      `${ORIGIN}/sitemap-self.xml`,
      `${ORIGIN}/sitemap-story.xml`
    ]);
    expect(locs(files.get("sitemap-story.xml") ?? "")).toEqual([
      `${ORIGIN}/story/one/`,
      `${ORIGIN}/story/two/`
    ]);
    expect(locs(files.get("sitemap-pages.xml") ?? "")).toEqual([`${ORIGIN}/`]);
    const everything = [...files]
      .filter(([path]) => path.startsWith("sitemap-"))
      .flatMap(([, xml]) => locs(xml));
    expect(everything).not.toContain(`${ORIGIN}/hidden/`);
    expect(everything).not.toContain(`${ORIGIN}/moved/`);
    expect(everything).not.toContain(`${ORIGIN}/404.html`);
    expect(everything).toContain(`${ORIGIN}/self/`);
  });

  it("can split by section instead", () => {
    const { files } = build({ origin: ORIGIN, groupBy: "section", news: false }, pages);
    expect(files.get("sitemap.xml")).toContain("<sitemapindex");
    expect(files.has("sitemap-gardening.xml")).toBe(true);
    expect(locs(files.get("sitemap-gardening.xml") ?? "")).toHaveLength(2);
  });

  it("writes a valid urlset: absolute, escaped URLs and dates", () => {
    const { files } = build(
      { origin: ORIGIN, news: false },
      { "a&b/index.html": article("Amp", "2026-03-04T05:06:07Z") }
    );
    const xml = files.get("sitemap.xml") ?? "";
    expect(xml).toMatch(
      /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/
    );
    expect(xml).toContain(`<loc>${ORIGIN}/a&amp;b/</loc>`);
    expect(xml).toContain("<lastmod>2026-03-04T05:06:07Z</lastmod>");
  });

  it("splits a collection past 50,000 URLs and lists every part in the index", () => {
    const plugin = getPlugin("seo")!;
    const pages = Array.from({ length: 50_001 }, (_, i) => ({
      path: `p/${i}.html`,
      url: `/p/${i}.html`,
      title: "",
      description: "",
      date: "",
      section: "",
      tags: [],
      image: "",
      fields: {}
    }));
    const files = new Map(
      (
        plugin.hooks.generate?.({
          settings: plugin.settings.parse({ origin: ORIGIN, news: false }),
          site: {},
          index: { pages },
          changed: { all: true, paths: new Set() },
          readFile: () => null
        }) ?? []
      ).map((file) => [file.path, String(file.body)])
    );
    expect(locs(files.get("sitemap-p.xml") ?? "")).toHaveLength(50_000);
    expect(locs(files.get("sitemap-p-2.xml") ?? "")).toHaveLength(1);
    expect(locs(files.get("sitemap.xml") ?? "")).toEqual([
      `${ORIGIN}/sitemap-p.xml`,
      `${ORIGIN}/sitemap-p-2.xml`
    ]);
  });

  it("is rebuilt from the pages of each build, so a newly published page appears and a removed one goes", () => {
    const settings = { origin: ORIGIN, news: false };
    const first = build(settings, { "a/index.html": doc("") });
    const second = build(settings, { "a/index.html": doc(""), "b/index.html": doc("") });
    const third = build(settings, { "b/index.html": doc("") });
    const listed = (built: Built) => locs(built.files.get("sitemap.xml") ?? "");
    expect(listed(first)).toEqual([`${ORIGIN}/a/`]);
    expect(listed(second)).toEqual([`${ORIGIN}/a/`, `${ORIGIN}/b/`]);
    expect(listed(third)).toEqual([`${ORIGIN}/b/`]);
  });

  it("writes no sitemap without the live address, because a sitemap needs absolute URLs", () => {
    const { files } = build({}, { "a/index.html": doc("") });
    expect(files.has("sitemap.xml")).toBe(false);
    expect(files.has("robots.txt")).toBe(false);
  });
});

describe("news sitemap", () => {
  const pages = {
    "story/new/index.html": article(
      "New",
      iso(0),
      '<script type="application/ld+json">{"@type":"NewsArticle"}</script>'
    ),
    "story/old/index.html": article(
      "Old",
      iso(10),
      '<script type="application/ld+json">{"@type":"NewsArticle"}</script>'
    ),
    "story/plain/index.html": article("Plain", iso(0))
  };

  it("lists NewsArticle pages from the last two days, with the Google news fields", () => {
    const { files } = build({ origin: ORIGIN, siteName: "Example Times" }, pages);
    const xml = files.get("news-sitemap.xml") ?? "";
    expect(xml).toContain('xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"');
    expect(locs(xml)).toEqual([`${ORIGIN}/story/new/`]);
    expect(xml).toContain("<news:name>Example Times</news:name>");
    expect(xml).toContain("<news:language>en</news:language>");
    expect(xml).toContain("<news:title>New</news:title>");
    expect(xml).toMatch(/<news:publication_date>\d{4}-\d\d-\d\dT/);
    expect(files.get("robots.txt")).toContain(`Sitemap: ${ORIGIN}/news-sitemap.xml`);
  });

  it("is listed in the sitemap index when the site writes one", () => {
    const { files } = build({ origin: ORIGIN, groupBy: "path" }, pages);
    expect(locs(files.get("sitemap.xml") ?? "")).toContain(`${ORIGIN}/news-sitemap.xml`);
    expect(files.get("robots.txt")).not.toContain("news-sitemap");
  });

  it("takes the pages a schema rule calls NewsArticle, and a longer window", () => {
    const { files } = build(
      {
        origin: ORIGIN,
        newsMaxAgeDays: 30,
        schemas: [{ match: "/story/*", type: "NewsArticle" }]
      },
      pages
    );
    expect(locs(files.get("news-sitemap.xml") ?? "")).toEqual([
      `${ORIGIN}/story/new/`,
      `${ORIGIN}/story/plain/`,
      `${ORIGIN}/story/old/`
    ]);
  });

  it("writes no news sitemap when nothing is recent, or when it is off", () => {
    expect(
      build({ origin: ORIGIN }, { "a/index.html": doc("") }).files.has("news-sitemap.xml")
    ).toBe(false);
    expect(build({ origin: ORIGIN, news: false }, pages).files.has("news-sitemap.xml")).toBe(false);
  });
});

describe("robots.txt", () => {
  it("allows crawling and points at the sitemap", () => {
    const { files } = build({ origin: ORIGIN }, {});
    expect(files.get("robots.txt")).toBe(
      `User-agent: *\nDisallow:\n\nSitemap: ${ORIGIN}/sitemap.xml\n`
    );
  });

  it("lists the paths the site asks crawlers to skip", () => {
    const { files } = build({ origin: ORIGIN, disallow: ["/admin", "/search"] }, {});
    expect(files.get("robots.txt")).toContain("Disallow: /admin\nDisallow: /search\n");
  });

  it("keeps the site's own robots.txt", () => {
    const { files } = build({ origin: ORIGIN }, {}, { "robots.txt": "User-agent: *\nDisallow: /" });
    expect(files.has("robots.txt")).toBe(false);
  });
});

describe("canonical links", () => {
  it("adds an absolute canonical to a page that has none", () => {
    const { pages } = build(
      { origin: ORIGIN },
      { "news/index.html": doc(""), "about.html": doc("") }
    );
    expect(pages.get("news/index.html")).toContain(`<link rel="canonical" href="${ORIGIN}/news/">`);
    expect(pages.get("about.html")).toContain(`<link rel="canonical" href="${ORIGIN}/about.html">`);
  });

  it("leaves a page that has one, a noindex page, and an error page alone", () => {
    const own = doc('<link rel="canonical" href="https://other.example/x">');
    const noindex = doc('<meta name="robots" content="noindex">');
    const { pages } = build(
      { origin: ORIGIN },
      { "a/index.html": own, "b/index.html": noindex, "404.html": doc("") }
    );
    expect(pages.get("a/index.html")?.match(/rel="canonical"/g)).toHaveLength(1);
    expect(pages.get("a/index.html")).toContain("https://other.example/x");
    expect(pages.get("b/index.html")).not.toContain("canonical");
    expect(pages.get("404.html")).not.toContain("canonical");
  });

  it("adds none without the live address, and can be turned off", () => {
    expect(build({}, { "a/index.html": doc("") }).pages.get("a/index.html")).not.toContain(
      "canonical"
    );
    expect(
      build({ origin: ORIGIN, canonical: false }, { "a/index.html": doc("") }).pages.get(
        "a/index.html"
      )
    ).not.toContain('rel="canonical"');
  });
});

/**
 * The properties schema.org defines for each type we write, with what Google
 * asks for. A property outside this list, or a value of the wrong shape,
 * fails the test.
 */
const VOCABULARY: Record<string, { allowed: string[]; required: string[] }> = {
  Article: {
    allowed: [
      "headline",
      "description",
      "image",
      "datePublished",
      "dateModified",
      "author",
      "publisher",
      "mainEntityOfPage",
      "articleSection",
      "keywords"
    ],
    required: ["headline"]
  },
  NewsArticle: {
    allowed: [
      "headline",
      "description",
      "image",
      "datePublished",
      "dateModified",
      "author",
      "publisher",
      "mainEntityOfPage",
      "articleSection",
      "keywords"
    ],
    required: ["headline"]
  },
  BlogPosting: {
    allowed: [
      "headline",
      "description",
      "image",
      "datePublished",
      "dateModified",
      "author",
      "publisher",
      "mainEntityOfPage",
      "articleSection",
      "keywords"
    ],
    required: ["headline"]
  },
  Event: {
    allowed: ["name", "startDate", "endDate", "description", "image", "url", "location"],
    required: ["name", "startDate"]
  },
  Person: { allowed: ["name", "description", "image", "url"], required: ["name"] },
  BreadcrumbList: { allowed: ["itemListElement"], required: ["itemListElement"] },
  ListItem: { allowed: ["position", "name", "item"], required: ["position", "name"] },
  Place: { allowed: ["name"], required: ["name"] },
  Organization: { allowed: ["name"], required: ["name"] },
  WebPage: { allowed: ["@id"], required: ["@id"] }
};

function validate(node: unknown, root = true): void {
  if (Array.isArray(node)) return node.forEach((item) => validate(item, false));
  if (typeof node !== "object" || node === null) return;
  const record = node as Record<string, unknown>;
  if (root) expect(record["@context"]).toBe("https://schema.org");
  const type = record["@type"] as string;
  const vocabulary = VOCABULARY[type];
  expect(vocabulary, `unknown type ${type}`).toBeDefined();
  for (const key of Object.keys(record)) {
    if (key === "@context" || key === "@type") continue;
    expect(vocabulary?.allowed, `${type}.${key}`).toContain(key);
    validate(record[key], false);
  }
  for (const key of vocabulary?.required ?? []) expect(record[key], `${type}.${key}`).toBeTruthy();
  for (const key of ["datePublished", "dateModified", "startDate", "endDate"]) {
    if (record[key] !== undefined)
      expect(Number.isNaN(Date.parse(String(record[key])))).toBe(false);
  }
  for (const key of ["url", "item"]) {
    if (typeof record[key] === "string") expect(record[key]).toMatch(/^https:\/\//);
  }
}

describe("structured data", () => {
  it("writes an Article from the page's facts, with the publisher, and it validates", () => {
    const { pages } = build(
      { origin: ORIGIN, siteName: "Example" },
      {
        "story/big/index.html": article(
          "Big win",
          "2026-02-03T04:05:06Z",
          '<meta property="article:modified_time" content="2026-02-04T00:00:00Z"><meta name="author" content="Pat Smith"><meta property="article:tag" content="gardening"><meta property="article:tag" content="featured">'
        )
      }
    );
    const blocks = ldBlocks(pages.get("story/big/index.html") ?? "");
    const found = blocks.find((block) => block["@type"] === "Article");
    expect(found).toMatchObject({
      headline: "Big win",
      datePublished: "2026-02-03T04:05:06Z",
      dateModified: "2026-02-04T00:00:00Z",
      author: { "@type": "Person", name: "Pat Smith" },
      publisher: { "@type": "Organization", name: "Example" },
      mainEntityOfPage: { "@type": "WebPage", "@id": `${ORIGIN}/story/big/` },
      articleSection: "Gardening",
      keywords: "gardening, featured",
      image: [`${ORIGIN}/img/Big%20win.jpg`]
    });
    blocks.forEach((block) => validate(block));
  });

  it("writes an Event, a Person, and a NewsArticle where a schema rule says so, and they validate", () => {
    const { pages } = build(
      {
        origin: ORIGIN,
        schemas: [
          { match: "/events/*", type: "Event" },
          { match: "/people/*", type: "Person" },
          { match: "/news/*", type: "NewsArticle" }
        ]
      },
      {
        "events/open/index.html": doc(
          '<meta name="description" content="The big one"><meta property="event:start_time" content="2026-06-01T09:00:00-04:00"><meta property="event:end_time" content="2026-06-04T18:00:00-04:00"><meta property="event:location" content="Fernwood Garden Club">',
          "<h1>Open Garden</h1>"
        ),
        "people/pat/index.html": doc(
          '<meta property="profile:first_name" content="Pat"><meta property="profile:last_name" content="Smith">',
          "<h1>Pat</h1>"
        ),
        "news/win/index.html": article("Win", "2026-02-03T04:05:06Z")
      }
    );
    const event = ldBlocks(pages.get("events/open/index.html") ?? "").find(
      (b) => b["@type"] === "Event"
    );
    expect(event).toMatchObject({
      name: "Open Garden",
      startDate: "2026-06-01T09:00:00-04:00",
      endDate: "2026-06-04T18:00:00-04:00",
      url: `${ORIGIN}/events/open/`,
      location: { "@type": "Place", name: "Fernwood Garden Club" }
    });
    const person = ldBlocks(pages.get("people/pat/index.html") ?? "").find(
      (b) => b["@type"] === "Person"
    );
    expect(person).toMatchObject({ name: "Pat Smith", url: `${ORIGIN}/people/pat/` });
    const news = ldBlocks(pages.get("news/win/index.html") ?? "").find(
      (b) => b["@type"] === "NewsArticle"
    );
    expect(news).toMatchObject({ headline: "Win" });
    for (const path of ["events/open/index.html", "people/pat/index.html", "news/win/index.html"]) {
      ldBlocks(pages.get(path) ?? "").forEach((block) => validate(block));
    }
  });

  it("writes a BreadcrumbList from the address, and it validates", () => {
    const { pages } = build(
      { origin: ORIGIN },
      { "story/big-win/index.html": article("Big win", "2026-02-03T04:05:06Z") }
    );
    const crumbs = ldBlocks(pages.get("story/big-win/index.html") ?? "").find(
      (block) => block["@type"] === "BreadcrumbList"
    );
    expect(crumbs?.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: `${ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: "Story", item: `${ORIGIN}/story/` },
      { "@type": "ListItem", position: 3, name: "Big win", item: `${ORIGIN}/story/big-win/` }
    ]);
    validate(crumbs);
  });

  it("writes no breadcrumbs for the home page, and none when they are off", () => {
    const home = ldBlocks(
      build({ origin: ORIGIN }, { "index.html": doc("") }).pages.get("index.html") ?? ""
    );
    expect(home.map((block) => block["@type"])).toEqual(["WebSite"]);
    const off = build({ origin: ORIGIN, breadcrumbs: false }, { "a/b/index.html": doc("") });
    expect(ldBlocks(off.pages.get("a/b/index.html") ?? "")).toEqual([]);
  });

  it("does not add a type the page already carries", () => {
    const own = article(
      "Own",
      "2026-02-03T04:05:06Z",
      '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsArticle","headline":"Own"},{"@type":"BreadcrumbList","itemListElement":[]}]}</script>'
    );
    const { pages } = build({ origin: ORIGIN }, { "story/own/index.html": own });
    expect(ldBlocks(pages.get("story/own/index.html") ?? "")).toHaveLength(1);
  });

  it("skips an Event with no start date, and noindex pages", () => {
    const { pages } = build(
      { origin: ORIGIN, breadcrumbs: false, schemas: [{ match: "/e/*", type: "Event" }] },
      {
        "e/none/index.html": doc("", "<h1>No date</h1>"),
        "e/hidden/index.html": doc(
          '<meta name="robots" content="noindex"><meta property="event:start_time" content="2026-06-01">'
        )
      }
    );
    expect(ldBlocks(pages.get("e/none/index.html") ?? "")).toEqual([]);
    expect(ldBlocks(pages.get("e/hidden/index.html") ?? "")).toEqual([]);
  });

  it("cannot be broken out of the script tag by a title", () => {
    const { pages } = build(
      { origin: ORIGIN },
      {
        "story/x/index.html": article("</script><script>alert(1)</script>", "2026-02-03T04:05:06Z")
      }
    );
    const html = pages.get("story/x/index.html") ?? "";
    expect(
      ldBlocks(html).some((block) => block.headline === "</script><script>alert(1)</script>")
    ).toBe(true);
  });

  it("can be turned off", () => {
    const { pages } = build(
      { origin: ORIGIN, structuredData: false },
      { "story/x/index.html": article("X", "2026-02-03T04:05:06Z") }
    );
    expect(ldBlocks(pages.get("story/x/index.html") ?? "")).toEqual([]);
  });
});

describe("noindex on other hosts", () => {
  it("sends X-Robots-Tag from every host except the live site and the production hosts", () => {
    const { rules } = build({ origin: ORIGIN, productionHosts: ["example.com"] }, {});
    expect(rules).toEqual([
      {
        kind: "response-header",
        name: "X-Robots-Tag",
        value: "noindex, nofollow",
        unlessHosts: ["www.example.com", "example.com"]
      }
    ]);
    expect(edgeHeaders(rules as never, "www.example.com")).toEqual({});
    expect(edgeHeaders(rules as never, "example.com")).toEqual({});
    expect(edgeHeaders(rules as never, "preview.example.com")).toEqual({
      "X-Robots-Tag": "noindex, nofollow"
    });
    expect(edgeHeaders(rules as never, "my-site.sites.example.net")).toEqual({
      "X-Robots-Tag": "noindex, nofollow"
    });
  });

  it("sends nothing until a production host is set, because no host is known to be the live one", () => {
    expect(build({}, {}).rules).toEqual([]);
  });

  it("can be turned off", () => {
    expect(build({ origin: ORIGIN, noindexOtherHosts: false }, {}).rules).toEqual([]);
  });
});

describe("import discovery", () => {
  it("takes the live address from the canonical links, and the host as the production host", () => {
    const found = discoverPlugins({
      importer: "crawl",
      sourceUrl: "https://staging.example.net/",
      pages: [
        {
          path: "index.html",
          html: doc(`<link rel="canonical" href="${ORIGIN}/">`)
        },
        { path: "news/index.html", html: doc(`<link rel="canonical" href="${ORIGIN}/news/">`) }
      ]
    });
    expect(found.config.plugins.seo).toEqual({
      enabled: true,
      source: "import",
      settings: { origin: ORIGIN, productionHosts: ["www.example.com"] }
    });
  });

  it("is not taken from one page whose canonical link names another site", () => {
    const found = discoverPlugins({
      importer: "crawl",
      pages: [
        { path: "about.html", html: doc(`<link rel="canonical" href="https://partner.test/a">`) },
        { path: "index.html", html: doc(`<link rel="canonical" href="${ORIGIN}/">`) }
      ]
    });
    expect(found.config.plugins.seo?.settings).toEqual({
      origin: ORIGIN,
      productionHosts: ["www.example.com"]
    });
    const homeless = discoverPlugins({
      importer: "crawl",
      pages: [
        { path: "a.html", html: doc(`<link rel="canonical" href="https://partner.test/a">`) },
        { path: "b.html", html: doc(`<link rel="canonical" href="${ORIGIN}/b">`) },
        { path: "c.html", html: doc(`<link rel="canonical" href="${ORIGIN}/c">`) }
      ]
    });
    expect(homeless.config.plugins.seo?.settings).toMatchObject({ origin: ORIGIN });
  });

  it("falls back to the address the site was imported from", () => {
    const found = discoverPlugins({
      importer: "crawl",
      sourceUrl: "https://www.example.org/start",
      pages: [{ path: "index.html", html: doc("") }]
    });
    expect(found.config.plugins.seo?.settings).toMatchObject({ origin: "https://www.example.org" });
  });

  it("finds nothing on a page deep in the site, so a large import does not make a claim per page", () => {
    const found = discoverPlugins({
      importer: "crawl",
      pages: [
        { path: "a/b/c/index.html", html: doc(`<link rel="canonical" href="${ORIGIN}/a/b/c/">`) }
      ]
    });
    expect(found.config.plugins.seo).toBeUndefined();
  });
});
