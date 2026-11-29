import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import { resolveEdge } from "../edge";
import { getPlugin } from "../registry";
import { describeSettings } from "../settings-form";
import "../index";
import { inferPager, pageHref, paginate } from "./pagination";

function article(day: number, extra: { section?: string; tags?: string[] } = {}) {
  const date = new Date(Date.UTC(2024, 0, day)).toISOString().slice(0, 10);
  const ld = {
    "@type": "NewsArticle",
    headline: `Story ${String(day).padStart(2, "0")}`,
    datePublished: date,
    ...(extra.section ? { articleSection: extra.section } : {}),
    ...(extra.tags ? { keywords: extra.tags.join(", ") } : {})
  };
  return `<!doctype html><html><head><title>Story ${day}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><h1>Story ${day}</h1></body></html>`;
}

function build(
  settings: Record<string, unknown>,
  days: number[],
  files: Record<string, string> = {},
  tagsFor?: (day: number) => { section?: string; tags?: string[] }
) {
  const config = JSON.stringify({
    version: 1,
    plugins: { pagination: { enabled: true, settings } }
  });
  const pb = PluginBuild.create({
    configText: config,
    readFile: (path) => files[path] ?? null
  });
  if (!pb) throw new Error("expected a build");
  for (const day of days)
    pb.page(`stories/s${String(day).padStart(2, "0")}.html`, article(day, tagsFor?.(day)));
  const out = new Map(pb.finish().map((file) => [file.path, String(file.body)]));
  return out;
}

const ids = (html: string) => [...html.matchAll(/Story (\d\d)/g)].map((match) => Number(match[1]));
const days = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

describe("paginate", () => {
  const items = days(10).map((day) => ({ time: day, url: `/s${day}` }) as never);

  it("fresh numbering puts the newest items on page 1 and shifts as items are added", () => {
    const { pages, total } = paginate(items, 4, "newest-first", "fresh");
    expect(total).toBe(3);
    expect(pages.map((page) => page.items.map((item: { time: number }) => item.time))).toEqual([
      [10, 9, 8, 7],
      [6, 5, 4, 3],
      [2, 1]
    ]);
    expect(pages[0]).toMatchObject({ number: 1, prev: null, next: 2 });
    expect(pages[2]).toMatchObject({ number: 3, prev: 2, next: null });
  });

  it("stable numbering numbers from the oldest and adds a full landing page of the newest", () => {
    const { pages } = paginate(items, 4, "newest-first", "stable");
    const byNumber = Object.fromEntries(
      pages.map((page) => [page.number, page.items.map((item: { time: number }) => item.time)])
    );
    expect(byNumber[1]).toEqual([4, 3, 2, 1]);
    expect(byNumber[3]).toEqual([10, 9]);
    expect(byNumber[0]).toEqual([10, 9, 8, 7]);
    const landing = pages.find((page) => page.number === 0);
    expect(landing).toMatchObject({ prev: 3, next: null });
  });

  it("can list oldest first", () => {
    const { pages } = paginate(items, 4, "oldest-first", "fresh");
    expect(pages[0]?.items.map((item: { time: number }) => item.time)).toEqual([1, 2, 3, 4]);
  });
});

describe("addresses", () => {
  it("builds path, offset, and page-query addresses", () => {
    const fresh = { numbering: "fresh" as const };
    expect(pageHref({ ...fresh, urlScheme: "path" }, "/news", 1, 12)).toBe("/news/");
    expect(pageHref({ ...fresh, urlScheme: "path" }, "/news", 3, 12)).toBe("/news/page/3/");
    expect(pageHref({ ...fresh, urlScheme: "offset" }, "/news", 1, 12)).toBe("/news");
    expect(pageHref({ ...fresh, urlScheme: "offset" }, "/news", 3, 12)).toBe("/news?offset=24");
    expect(pageHref({ ...fresh, urlScheme: "page" }, "/news", 2, 12)).toBe("/news?page=2");
    expect(pageHref({ ...fresh, urlScheme: "path" }, "/", 2, 12)).toBe("/page/2/");
    expect(pageHref({ ...fresh, urlScheme: "offset" }, "/", 2, 12)).toBe("/?offset=12");
  });
});

describe("generated pages", () => {
  it("writes the landing at the base and numbered pages under /page/n/", () => {
    const out = build({ pageSize: 4 }, days(10));
    expect([...out.keys()].sort()).toEqual([
      "news/index.html",
      "news/page/2/index.html",
      "news/page/3/index.html"
    ]);
    expect(ids(out.get("news/index.html") ?? "")).toEqual([10, 9, 8, 7]);
    expect(ids(out.get("news/page/3/index.html") ?? "")).toEqual([2, 1]);
  });

  it("numbered mode shows a windowed pager with the current page marked", () => {
    const out = build({ pageSize: 2 }, days(20));
    const page5 = out.get("news/page/5/index.html") ?? "";
    expect(page5).toContain('<span aria-current="page">5</span>');
    expect(page5).toContain('<a href="/news/page/3/" aria-label="Page 3">3</a>');
    expect(page5).toContain('<a href="/news/page/7/" aria-label="Page 7">7</a>');
    expect(page5).toContain('<a href="/news/" aria-label="Page 1">1</a>');
    expect(page5).toContain('<a href="/news/page/10/" aria-label="Page 10">10</a>');
    expect(page5).toContain('class="gap"');
    expect(page5).toContain('<a rel="prev" href="/news/page/4/">Previous</a>');
    expect(page5).toContain('<a rel="next" href="/news/page/6/">Next</a>');
  });

  it("prev-next mode has no page numbers, and a one-page list has no pager", () => {
    const out = build({ pageSize: 4, mode: "prev-next" }, days(10));
    const page2 = out.get("news/page/2/index.html") ?? "";
    expect(page2).toContain('rel="prev"');
    expect(page2).toContain('rel="next"');
    expect(page2).not.toContain('aria-label="Page');
    expect(build({ pageSize: 50 }, days(3)).get("news/index.html")).not.toContain('class="pager"');
  });

  it("adds canonical and rel prev/next tags to the head, with the origin when set", () => {
    const out = build({ pageSize: 4, origin: "https://www.example.com" }, days(10));
    const page2 = out.get("news/page/2/index.html") ?? "";
    expect(page2).toContain('<link rel="canonical" href="https://www.example.com/news/page/2/">');
    expect(page2).toContain('<link rel="prev" href="https://www.example.com/news/">');
    expect(page2).toContain('<link rel="next" href="https://www.example.com/news/page/3/">');
    expect(page2.indexOf("canonical")).toBeLessThan(page2.indexOf("</head>"));
    const landing = out.get("news/index.html") ?? "";
    expect(landing).not.toContain('rel="prev"');
    const base =
      build({ pageSize: 4, canonical: "base" }, days(10)).get("news/page/3/index.html") ?? "";
    expect(base).toContain('<link rel="canonical" href="/news/">');
  });

  it("replaces stale canonical and prev/next links from the listing template", () => {
    const template = `<html><head><link rel="canonical" href="/news/"><link rel="prev" href="/old/"><link rel="next" href="/news/page/2/"></head><body><!--#listing item -->{{headline}}<!--#listing /item --></body></html>`;
    const page2 =
      build({ pageSize: 4 }, days(10), { "_templates/listing.html": template }).get(
        "news/page/2/index.html"
      ) ?? "";
    expect(page2.match(/rel="canonical"/g)).toHaveLength(1);
    expect(page2).toContain('<link rel="canonical" href="/news/page/2/">');
    expect(page2.match(/<link rel="prev"/g)).toHaveLength(1);
    expect(page2).toContain('<link rel="prev" href="/news/">');
    expect(page2.match(/<link rel="next"/g)).toHaveLength(1);
    expect(page2).toContain('<link rel="next" href="/news/page/3/">');
    expect(page2).not.toContain('href="/old/"');
  });

  it("uses ?offset= addresses with a matching edge rule, and files stay under /page/n/", () => {
    const config = JSON.stringify({
      version: 1,
      plugins: {
        pagination: {
          enabled: true,
          settings: {
            pageSize: 12,
            urlScheme: "offset",
            groups: [{ id: "all", title: "All stories", match: "all", base: "/stories/all" }]
          }
        }
      }
    });
    const pb = PluginBuild.create({ configText: config, readFile: () => null });
    for (const day of days(30)) pb?.page(`s${day}.html`, article(day));
    const files = new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    const landing = files.get("stories/all/index.html") ?? "";
    expect(landing).toContain('<a href="/stories/all?offset=12" aria-label="Page 2">2</a>');
    expect(landing).toContain('<link rel="next" href="/stories/all?offset=12">');
    const edge = JSON.parse(files.get("_flagstage/edge.json") ?? "{}").rules;
    expect(edge).toEqual([
      {
        kind: "query-rewrite",
        path: "/stories/all",
        param: "offset",
        mode: "offset",
        size: 12,
        to: "/stories/all/page/{n}/"
      }
    ]);
    expect(resolveEdge(edge, "/stories/all", new URLSearchParams("offset=24"))).toEqual({
      type: "rewrite",
      path: "/stories/all/page/3/"
    });
    expect(files.has("stories/all/page/3/index.html")).toBe(true);
  });

  it("makes sections and tags into their own lists", () => {
    const out = build(
      {
        pageSize: 2,
        groups: [
          { id: "sections", title: "{section}", match: "section", base: "/sections/{section}" }
        ]
      },
      days(6),
      {},
      (day) => ({ section: day % 2 ? "Golf Tips" : "Events" })
    );
    expect([...out.keys()].sort()).toEqual([
      "sections/events/index.html",
      "sections/events/page/2/index.html",
      "sections/golf-tips/index.html",
      "sections/golf-tips/page/2/index.html"
    ]);
    expect(out.get("sections/golf-tips/index.html")).toContain("<h1>Golf Tips</h1>");
  });

  it("keeps the starter news, section, and tag listings by default", () => {
    const out = build({ pageSize: 2 }, days(4), {}, (day) => ({
      section: day % 2 ? "Golf Tips" : "Events",
      tags: ["Featured"]
    }));
    expect(out.has("news/index.html")).toBe(true);
    expect(out.has("sections/events/index.html")).toBe(true);
    expect(out.has("sections/golf-tips/index.html")).toBe(true);
    expect(out.has("tags/featured/index.html")).toBe(true);
  });

  it("lists a tagged article once when its metadata repeats the same tag", () => {
    const out = build(
      {
        groups: [{ id: "tags", title: "{tag}", match: "tag", base: "/tags/{tag}" }]
      },
      [1],
      {},
      () => ({ tags: ["Golf", "Golf"] })
    );
    expect(out.get("tags/golf/index.html")?.match(/<li>/g)).toHaveLength(1);
  });

  it("uses the site's listing template when it has item markers, with a {{pageTitle}} placeholder", () => {
    const template = `<html><head><title>{{pageTitle}}</title></head><body><h2>{{title}}</h2><!--#listing item --><p class="i">{{headline}} {{date}}</p><!--#listing /item --><!--#listing pager --></body></html>`;
    const out = build({ pageSize: 5 }, days(8), { "_templates/listing.html": template });
    const page2 = out.get("news/page/2/index.html") ?? "";
    expect(page2).toContain("<title>News, page 2</title>");
    expect(page2.match(/class="i"/g)).toHaveLength(3);
    expect(page2).not.toContain("<!--#listing");
  });

  it("honors prev/next blocks in a template that has no pager marker, and appends a pager when it has neither", () => {
    const blocks = `<html><head></head><body><!--#listing item -->{{headline}}<!--#listing /item --><!--#listing next --><a rel="next" href="{{next}}">Older</a><!--#listing /next --></body></html>`;
    const out = build({ pageSize: 5 }, days(8), { "_templates/listing.html": blocks });
    expect(out.get("news/index.html")).toContain('<a rel="next" href="/news/page/2/">Older</a>');
    expect(out.get("news/index.html")).not.toContain('class="pager"');
    const bare = `<html><head></head><body><main><!--#listing item -->{{headline}}<!--#listing /item --></main></body></html>`;
    const appended =
      build({ pageSize: 5 }, days(8), { "_templates/listing.html": bare }).get("news/index.html") ??
      "";
    expect(appended.indexOf('class="pager"')).toBeGreaterThan(appended.indexOf("Story 08"));
    expect(appended.indexOf('class="pager"')).toBeLessThan(appended.indexOf("</main>"));
  });

  it("stands down for a site that has the older listing engine's file", () => {
    const out = build({ pageSize: 4 }, days(10), { ".flagstage/listings.json": "{}" });
    expect([...out.keys()]).toEqual([]);
  });

  it("leaves undated pages out", () => {
    const config = JSON.stringify({ version: 1, plugins: { pagination: { enabled: true } } });
    const pb = PluginBuild.create({ configText: config, readFile: () => null });
    pb?.page("about.html", "<html><head><title>About</title></head><body></body></html>");
    expect(pb?.finish()).toEqual([]);
  });
});

describe("load more and infinite", () => {
  it("writes item fragments, a load-more link with a no-script fallback, and the client module", () => {
    const out = build({ pageSize: 4, mode: "load-more" }, days(10));
    const landing = out.get("news/index.html") ?? "";
    expect(landing).toContain('class="load-more" rel="next" href="/news/page/2/"');
    expect(landing).toContain('data-fragment="/news/page/2/fragment.html"');
    expect(landing).toContain("<template data-listing-end></template>");
    const fragment = out.get("news/page/2/fragment.html") ?? "";
    expect(ids(fragment)).toEqual([6, 5, 4, 3]);
    expect(fragment).toContain(
      '<template data-listing-next data-fragment="/news/page/3/fragment.html" data-href="/news/page/3/">'
    );
    expect(out.get("news/page/3/fragment.html")).not.toContain("data-listing-next");
    expect(
      [...out.keys()].some((path) =>
        /^_flagstage\/m\/pagination\/load-more\.[0-9a-f]{10}\.js$/.test(path)
      )
    ).toBe(true);
    expect(landing).toContain('<script src="/_flagstage/islands.js" defer></script>');
  });

  it("marks the link for infinite scroll", () => {
    const out = build({ pageSize: 4, mode: "infinite" }, days(10));
    expect(out.get("news/index.html")).toContain('data-mode="infinite"');
  });

  it("writes no client module and no fragments for numbered mode", () => {
    const out = build({ pageSize: 4 }, days(10));
    expect([...out.keys()].some((path) => path.startsWith("_flagstage/"))).toBe(false);
    expect([...out.keys()].some((path) => path.endsWith("fragment.html"))).toBe(false);
  });
});

describe("settings", () => {
  const schema = () => getPlugin("pagination")?.settings;

  it("has sensible defaults and describes its form fields", () => {
    expect(schema()?.parse({})).toMatchObject({
      mode: "numbered",
      pageSize: 24,
      order: "newest-first",
      numbering: "fresh",
      urlScheme: "path",
      groups: [
        { id: "news", match: "all", base: "/news" },
        { id: "section", match: "section", base: "/sections/{section}" },
        { id: "tag", match: "tag", base: "/tags/{tag}" }
      ]
    });
    const fields = describeSettings(schema()!);
    expect(fields.find((field) => field.name === "mode")).toMatchObject({
      type: "choice",
      choices: ["numbered", "prev-next", "load-more", "infinite"]
    });
    expect(fields.find((field) => field.name === "pageSize")).toMatchObject({
      type: "number",
      defaultValue: 24
    });
    expect(fields.find((field) => field.name === "groups")?.type).toBe("json");
  });

  it("rejects combinations that cannot work, and names the field", () => {
    const check = (value: object) => schema()?.safeParse(value);
    expect(check({ numbering: "stable", urlScheme: "offset" })?.success).toBe(false);
    expect(check({ numbering: "stable", mode: "infinite" })?.success).toBe(false);
    expect(check({ origin: "https://example.com/path" })?.success).toBe(false);
    expect(check({ groups: [{ id: "x", match: "tag", base: "/tags" }] })?.success).toBe(false);
    expect(check({ groups: [{ id: "x", match: "all", base: "/tags/{tag}" }] })?.success).toBe(
      false
    );
    expect(check({ groups: [{ id: "x", base: "/news/" }] })?.success).toBe(false);
    expect(
      check({
        groups: [
          { id: "x", base: "/a" },
          { id: "x", base: "/b" }
        ]
      })?.success
    ).toBe(false);
    expect(
      check({
        groups: [
          { id: "one", base: "/news" },
          { id: "two", base: "/news" }
        ]
      })?.success
    ).toBe(false);
    expect(check({ pageSize: 0 })?.success).toBe(false);
  });
});

describe("inferPager", () => {
  it("reads a numbered pager with path addresses", () => {
    const html = `<nav class="pagination"><a href="/news/page/1/">1</a><a href="/news/page/2/">2</a><a href="/news/page/3/">3</a><a rel="next" href="/news/page/2/">Next</a></nav>`;
    expect(inferPager(html)).toMatchObject({ mode: "numbered", scheme: "path" });
  });

  it("reads offset addresses and their page size", () => {
    const html = `<ul class="pager"><li><a href="/stories/all?offset=24">3</a></li><li><a href="/stories/all?offset=12">2</a></li><li><a href="/stories/all?offset=36">4</a></li></ul>`;
    expect(inferPager(html)).toMatchObject({ mode: "numbered", scheme: "offset", size: 12 });
  });

  it("infers an offset page size from corroborating boundaries, not one arbitrary offset", () => {
    expect(
      inferPager('<a href="/stories/all?offset=24">3</a><a href="/stories/all?offset=36">4</a>')
    ).toMatchObject({ scheme: "offset", size: 12 });
    expect(inferPager('<a href="/stories/all?offset=24">Older</a>')).not.toHaveProperty("size");
  });

  it("reads previous and next links, load more buttons, and infinite scroll", () => {
    expect(
      inferPager('<link rel="next" href="/blog?page=2"><a href="/blog?page=2">Older posts</a>')
    ).toMatchObject({ mode: "prev-next", scheme: "page" });
    expect(inferPager('<button class="x">Load more stories</button>')).toMatchObject({
      mode: "load-more"
    });
    expect(
      inferPager('<div class="infinite-scroll"></div><a href="/a/page/2/">next</a>')
    ).toMatchObject({ mode: "infinite" });
  });

  it("returns null for a page with no pager", () => {
    expect(inferPager("<p>Hello <a href='/about'>about</a></p>")).toBeNull();
  });
});

describe("discovery", () => {
  const dated = (day: number) => ({ path: `news/s${day}/index.html`, html: article(day) });

  it("turns on pagination for a site with dated pages, using what the pager pages say", () => {
    const pager = {
      path: "news/index.html",
      html: `<nav class="pagination"><a href="/news?offset=12">2</a><a href="/news?offset=24">3</a></nav>`
    };
    const result = discoverPlugins({
      importer: "public",
      only: ["pagination"],
      pages: [dated(1), dated(2), dated(3), pager]
    });
    expect(result.config.plugins.pagination).toEqual({
      enabled: true,
      settings: {
        mode: "numbered",
        urlScheme: "offset",
        pageSize: 12,
        groups: [
          { id: "news", title: "", match: "all", base: "/news" },
          {
            id: "section",
            title: "{section}",
            match: "section",
            base: "/sections/{section}"
          },
          { id: "tag", title: "{tag}", match: "tag", base: "/tags/{tag}" }
        ]
      },
      source: "import"
    });
    expect(result.replaced.size).toBe(0);
  });

  it("falls back to the plugin's own defaults when there is no pager to read", () => {
    const result = discoverPlugins({
      importer: "wordpress",
      only: ["pagination"],
      pages: [dated(1), dated(2)]
    });
    expect(result.config.plugins.pagination?.settings).toEqual({});
  });

  it("declines a site with one dated page", () => {
    const result = discoverPlugins({
      importer: "public",
      only: ["pagination"],
      pages: [dated(1), { path: "about/index.html", html: "<p>x</p>" }]
    });
    expect(result.config.plugins.pagination).toBeUndefined();
    expect(result.report.rejected[0]?.reason).toMatch(/declined/);
  });
});

describe("the editor tool", () => {
  it("changes settings through setSettings and refuses a bad value", async () => {
    const { runPluginTool } = await import("../agent");
    const files = new Map<string, string>([
      [
        ".flagstage/plugins.json",
        JSON.stringify({ version: 1, plugins: { pagination: { enabled: true } } })
      ]
    ]);
    const io = {
      read: (p: string) => files.get(p) ?? null,
      write: (p: string, t: string) => void files.set(p, t),
      list: () => []
    };
    expect(
      runPluginTool("pagination_set_pagination", { mode: "load-more", pageSize: 12 }, io)?.error
    ).toBeUndefined();
    expect(
      JSON.parse(files.get(".flagstage/plugins.json") ?? "{}").plugins.pagination.settings
    ).toMatchObject({ mode: "load-more", pageSize: 12 });
    expect(runPluginTool("pagination_set_pagination", { pageSize: 0 }, io)?.error).toMatch(
      /pageSize/
    );
  });
});

describe("the list a pager belongs to", () => {
  it("reads the base path from where the pager links point, for each address style", () => {
    expect(
      inferPager(
        '<a href="/stories/all?offset=12">2</a><a href="/stories/all?offset=24">3</a>',
        "/stories/all/"
      )
    ).toMatchObject({ base: "/stories/all", scheme: "offset", size: 12 });
    expect(
      inferPager('<a href="/blog/page/2/">2</a><a href="/blog/page/3/">3</a>', "/blog/")
    ).toMatchObject({ base: "/blog", scheme: "path" });
    expect(
      inferPager('<a href="?offset=10">2</a><a href="?offset=20">3</a>', "/archive/")
    ).toMatchObject({ base: "/archive" });
    expect(
      inferPager('<a href="https://www.example.com/news?page=2">2</a>', "/news/")
    ).toMatchObject({ base: "/news", scheme: "page" });
    expect(inferPager('<a href="/page/2/">2</a><a href="/page/3/">3</a>', "/")).toMatchObject({
      base: "/"
    });
  });

  it("makes one list per pager page, with the page heading as its title, and no duplicates", () => {
    const pagerPage = (path: string, heading: string, links: string) => ({
      path,
      html: `<html><body><h1>${heading}</h1>${links}</body></html>`
    });
    const dated = (day: number) => ({ path: `s/${day}/index.html`, html: article(day) });
    const result = discoverPlugins({
      importer: "public",
      only: ["pagination"],
      pages: [
        dated(1),
        dated(2),
        pagerPage(
          "stories/all/index.html",
          "All stories",
          '<a href="/stories/all?offset=12">2</a><a href="/stories/all?offset=24">3</a>'
        ),
        pagerPage(
          "events/index.html",
          "Events &amp; news",
          '<a href="/events?offset=12">2</a><a href="/events?offset=24">3</a>'
        ),
        pagerPage(
          "events/page/2/index.html",
          "Events &amp; news",
          '<a href="/events/page/3/">3</a><a href="/events/page/4/">4</a>'
        )
      ]
    });
    const groups = (
      result.config.plugins.pagination?.settings as {
        groups: Array<{ id: string; title: string; base: string }>;
      }
    ).groups;
    expect(groups.map((entry) => [entry.id, entry.title, entry.base])).toEqual([
      ["events", "Events & news", "/events"],
      ["stories-all", "All stories", "/stories/all"],
      ["section", "{section}", "/sections/{section}"],
      ["tag", "{tag}", "/tags/{tag}"]
    ]);
    expect(getPlugin("pagination")?.settings.safeParse({ groups }).success).toBe(true);
  });
});
