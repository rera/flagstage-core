import { beforeAll, describe, expect, it } from "vitest";

import { discoverPlugins, PluginBuild } from "@flagstage/plugins";

import type { ImportResult } from "../types";
import { FIXTURE_SITE, TEMPLATE_GROUPS, groupHarness } from "./fixtures";
import { fileMap, previousFrom, textOf } from "./fixtures/harness";
import { unboundPaths } from "./template";

const decoder = new TextDecoder();

function pageFiles(result: ImportResult): Array<{ path: string; html: string }> {
  return [...fileMap(result)]
    .filter(([path]) => path.endsWith(".html") && !path.startsWith("_templates/"))
    .map(([path, body]) => ({ path, html: decoder.decode(body) }));
}

/** A group harness whose published pages are changed by `edit` before the importer samples them. */
function editedSite(edit: (html: string) => string) {
  const harness = groupHarness();
  const fetchPage = harness.site.fetchPage;
  harness.site.fetchPage = async (url) => {
    const fetched = await fetchPage(url);
    if (!fetched?.contentType.includes("html")) return fetched;
    return { ...fetched, body: new TextEncoder().encode(edit(decoder.decode(fetched.body))) };
  };
  return harness;
}

function jsonLd(html: string): Record<string, unknown> {
  const match = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  return JSON.parse(match?.[1] ?? "{}") as Record<string, unknown>;
}

describe("template groups", () => {
  let result: ImportResult;
  let files: Map<string, Uint8Array>;
  const page = (path: string) => textOf(result, path);

  beforeAll(async () => {
    result = await groupHarness().run();
    files = fileMap(result);
  });

  it("derives a template for every page type, and none are a plain fallback", () => {
    const report = JSON.parse(page(".flagstage/contentful/report.json")) as {
      types: Array<{ id: string; template: { origin: string } | null }>;
    };
    const origins = Object.fromEntries(
      report.types.map((type) => [type.id, type.template?.origin])
    );
    expect(origins).toMatchObject({
      article: "derived",
      hub: "derived",
      sectionPage: "derived",
      home: "derived",
      eventPage: "derived",
      seriesPage: "derived",
      longPage: "derived",
      partnerLanding: "derived"
    });
  });

  it("leaves no placeholder in any page and reports no unbound placeholder", () => {
    const pages = pageFiles(result);
    expect(pages.length).toBeGreaterThanOrEqual(20);
    for (const { path, html } of pages) {
      expect(html, path).not.toMatch(/\{\{\{?cf\./);
      expect(html, path).not.toContain("<!--cf:");
    }
    const unbound = result.report.plugins.filter((item) => item.kind === "unbound-placeholder");
    expect(unbound).toEqual([]);
  });

  it("names every group's sampled pages and finds them in the import", () => {
    for (const group of TEMPLATE_GROUPS) {
      for (const sample of group.samples) {
        const path = sample === "/" ? "index.html" : `${sample.slice(1)}/index.html`;
        expect(files.has(path), `${group.id}: ${path}`).toBe(true);
      }
    }
  });

  describe("articles and stories", () => {
    it("binds the byline, hero, author block, taxonomy link, tags, and related blocks", () => {
      const html = page("articles/the-seed-starting-routine/index.html");
      expect(html).toContain("<h1>The seed-starting routine every beginner needs</h1>");
      expect(html).toContain('<time datetime="');
      expect(html).toContain(`<a href="${FIXTURE_SITE}/topics/instruction">Instruction</a>`);
      expect(html).toContain("<h2>Maria Delgado</h2>");
      expect(html).toContain("Riverside Estate");
      expect(html).toContain("Photo: Acme Gardens.");
      expect(html).toContain('<ul class="tags">');
      expect(html).toContain("Related stories");
      expect(html).toContain('<a href="/articles/reading-soil">');
      expect(html).toContain("Recommended for you");
    });

    it("drops a block an article has no content for, and keeps its own lists", () => {
      const withRelated = page("articles/the-seed-starting-routine/index.html");
      const without = page("articles/winter-demo-days/index.html");
      expect(withRelated).toContain("Related stories");
      expect(without).not.toContain("Related stories");
      expect(without).toContain("Recommended for you");
      expect(without).not.toContain("the-seed-starting-routine/index");
      expect(without).toContain("Equipment notes from the winter demo days");
    });

    it("writes JSON-LD for each article from its own fields, image included", () => {
      const first = jsonLd(page("articles/the-seed-starting-routine/index.html"));
      const third = jsonLd(page("articles/winter-demo-days/index.html"));
      expect(first).toMatchObject({
        "@type": "NewsArticle",
        headline: "The seed-starting routine every beginner needs",
        author: { name: "Maria Delgado" }
      });
      expect(third).toMatchObject({
        headline: "Equipment notes from the winter demo days",
        author: { name: "Aisha Brooks" }
      });
      expect(String(first.image)).toContain("asset001");
      expect(String(third.image)).toContain("asset003");
      expect(first.datePublished).not.toBe(third.datePublished);
    });

    it("renders every embedded entry type in a body, from the site's own markup where it has one", () => {
      expect(page("_templates/cf-article.html")).toContain("{{{cf.body}}}");
      const html = page("articles/the-seed-starting-routine/index.html");
      expect(html).toContain("<blockquote><p>You never really master the short game");
      expect(html).toContain("<table>");
      expect(html).toContain('data-flagstage-kind="consent-script"');
      expect(html).toContain('data-flagstage-kind="promo"');
      expect(html).toContain('class="sx sx-faq"');
      expect(html).toContain('<aside class="cf-card">');
      expect(html).toContain('<figure><img src="/assets/contentful/');
    });

    it("gives a hub its own curated lead, and leaves the newest-first list to a plugin", () => {
      const news = page("hubs/news/index.html");
      const instruction = page("hubs/instruction/index.html");
      expect(news).toContain(
        '<section class="lead"><a href="/articles/the-seed-starting-routine">'
      );
      expect(instruction).toContain('<a href="/articles/reading-soil">');
      expect(instruction).toContain("<h2>How to read soil like a head gardener</h2>");
      expect(news).toContain("Editors' picks");
      expect(news).toContain("<h2>Latest</h2>");
      const template = page("_templates/cf-hub.html");
      expect(template).toContain('data-flagstage-area="template:related"');
      expect(template).not.toContain("event-volunteers");
    });
  });

  describe("landing and custom pages", () => {
    it("renders each section from the site's markup, not generic cards", () => {
      const html = page("sections/partners-overview/index.html");
      expect(html).toContain('class="sx sx-cta"');
      expect(html).toContain(`<a class="sx-btn" href="${FIXTURE_SITE}/partner/contact">`);
      expect(html).toContain('class="sx sx-quote"');
      expect(html).toContain("Jordan Lee");
      expect(html.match(/class="sx-faq__item"/g)).toHaveLength(3);
      expect(html).toContain("<summary>How long is a partnership?</summary>");
      expect(html.match(/class="sx-card"/g)).toHaveLength(4);
      expect(html).toContain('class="sx sx-tabs"');
      expect(html).not.toContain("cf-card");
    });

    it("binds sub-navigation and quick links from the entry, and drops them when absent", () => {
      const overview = page("sections/partners-overview/index.html");
      const sponsors = page("sections/sponsors/index.html");
      expect(overview).toContain('aria-label="In this section"');
      expect(overview).toContain('<a href="/sections/programs">Programs</a>');
      expect(overview).toContain("Media kit");
      expect(sponsors).toContain('aria-label="In this section"');
      expect(sponsors).not.toContain("Media kit");
      expect(sponsors).not.toContain("Quick links");
    });

    it("gives each page its own sections", () => {
      const sponsors = page("sections/sponsors/index.html");
      expect(sponsors).toContain('class="sx sx-quote"');
      expect(sponsors).not.toContain('class="sx sx-cta"');
      expect(sponsors).not.toContain('class="sx-faq__item"');
    });

    it("gives each curated strip on the home page its own stories", () => {
      const home = page("index.html");
      const strips = home.split('<section class="strip">').slice(1);
      expect(strips).toHaveLength(2);
      expect(strips[0]).toContain("Top stories");
      expect(strips[0]).toContain("/articles/the-seed-starting-routine");
      expect(strips[0]).not.toContain("/articles/junior-numbers");
      expect(strips[1]).toContain("<h2>Instruction</h2>");
      expect(strips[1]).toContain("/articles/junior-numbers");
      expect(strips[1]).not.toContain("/articles/the-seed-starting-routine");
    });

    it("leaves a collection block and the newest list on the home page to a plugin", () => {
      const home = page("index.html");
      expect(home).toContain("<h2>Latest news</h2>");
      expect(home).toContain('data-flagstage-kind="related"');
      const areas = JSON.parse(page(".flagstage/contentful/areas.json")).areas as Array<{
        kind: string;
        origin: string;
      }>;
      expect(areas.some((area) => area.origin === "template" && area.kind === "related")).toBe(
        true
      );
    });
  });

  describe("events and live", () => {
    it("binds the series link, venue, dates, related stories, and partner references", () => {
      const html = page("events/summer-open/index.html");
      expect(html).toContain('<a href="/series/regional-series">Regional Series</a>');
      expect(html).toContain("<span>Lakeside Garden Club</span>");
      expect(html).toContain('<time datetime="');
      expect(html).toContain("Related stories");
      expect(html).toContain('<a href="/articles/the-seed-starting-routine">');
      expect(html).toContain("<h3>Acme Seeds</h3>");
      expect(html).toContain('<a href="https://acme.example/seeds">Visit Acme</a>');
      const winter = page("events/autumn-classic/index.html");
      expect(winter).toContain('<a href="/series/veterans-series">Veterans Series</a>');
      expect(winter).toContain("<h3>Rootline Supply</h3>");
      expect(winter).not.toContain("Acme Seeds");
    });

    it("gives each partner its own logo", () => {
      const html = page("events/summer-open/index.html");
      const logos = [...html.matchAll(/<div class="partner"><img src="([^"]+)"/g)].map(
        (match) => match[1]
      );
      expect(logos).toHaveLength(2);
      expect(new Set(logos).size).toBe(2);
    });

    it("leaves the third-party results widget to a plugin and does not copy one event's", () => {
      const template = page("_templates/cf-eventPage.html");
      expect(template).toContain('data-flagstage-area="template:');
      expect(template).not.toContain("scores.partner.example");
      for (const slug of ["summer-open", "autumn-classic", "winter-cup"]) {
        expect(page(`events/${slug}/index.html`)).not.toContain("scores.partner.example");
      }
      const areas = JSON.parse(page(".flagstage/contentful/areas.json")).areas as Array<{
        origin: string;
        contentType: string;
        evidence: string;
      }>;
      expect(
        areas.some(
          (area) =>
            area.origin === "template" &&
            area.contentType === "eventPage" &&
            /iframe/.test(area.evidence)
        )
      ).toBe(true);
    });

    it("builds a series page with its related stories and partners", () => {
      const html = page("series/veterans-series/index.html");
      expect(html).toContain("<h1>Veterans Series</h1>");
      expect(html).toContain('<a href="/articles/reading-soil">');
      expect(html).toContain("<h3>Rootline Supply</h3>");
      expect(html).not.toContain("Acme Seeds");
    });
  });

  describe("long-form landings", () => {
    it("renders the timeline and the FAQ from the entry's own steps and questions", () => {
      const html = page("long/venture-fund/index.html");
      expect(html.match(/class="sx-timeline__step"/g)).toHaveLength(3);
      expect(html).toContain('<span class="sx-timeline__year">2025</span>');
      expect(html).toContain("<strong>First investments</strong>");
      expect(html.match(/class="sx-faq__item"/g)).toHaveLength(3);
      const grants = page("long/facility-grants/index.html");
      expect(grants).toContain("sx-timeline__step");
      expect(grants).not.toContain('class="sx-faq__item"');
    });

    it("embeds a form that posts to the site's form endpoint, and records it", () => {
      const html = page("long/venture-fund/index.html");
      const form = /<form[^>]*>/.exec(html)?.[0] ?? "";
      expect(form).toContain(
        'action="https://app.test/f/5b6c7d8e-1234-4abc-9def-0123456789ab/entry-leadForm1"'
      );
      expect(form).toContain('data-flagstage-form="entry-leadForm1"');
      expect(html).toContain('<input type="email" name="email" required>');
      expect(html).toContain('<textarea name="message"></textarea>');
      expect(html).toContain('<input type="text" name="website"');
      expect(html).toContain("Send message");
      expect(result.forms.map((item) => item.formKey)).toEqual(["entry-leadForm1"]);
    });

    it("keeps the site's own form inside a section that is not a form entry", async () => {
      const harness = editedSite((html) =>
        html.replace(
          /(<section class="sx sx-cta">[\s\S]*?)(<\/section>)/g,
          '$1<form action="/newsletter" method="post"><input type="email" name="email"><button>Join</button></form>$2'
        )
      );
      const imported = await harness.run();
      const html = textOf(imported, "long/venture-fund/index.html");
      const cta = /<section class="sx sx-cta">[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
      const action = /<form[^>]*action="https:\/\/app\.test\/f\/[^/]+\/([^"]+)"/.exec(cta)?.[1];
      expect(action).toBeDefined();
      expect(imported.forms.map((item) => item.formKey)).toContain(action);
    });

    it("does not record a form that only the sampled pages rendered", async () => {
      const harness = editedSite((html) =>
        html.replace(/<form action="\/contact"[\s\S]*?<\/form>/g, '<div class="vendor-form"></div>')
      );
      const imported = await harness.run();
      expect(textOf(imported, "long/venture-fund/index.html")).not.toContain("<form");
      expect(imported.forms.map((item) => item.formKey)).not.toContain("entry-leadForm1");
    });

    it("hands the embedded form to the Forms plugin", () => {
      const outcome = discoverPlugins({
        importer: "contentful",
        only: ["forms"],
        pages: [
          { path: "long/venture-fund/index.html", html: page("long/venture-fund/index.html") }
        ]
      });
      expect(outcome.config.plugins.forms).toMatchObject({ enabled: true, source: "import" });
    });

    it("builds partner landings with a promo and their own card references", () => {
      const html = page("partners/soil-equipment/index.html");
      expect(html).toContain('class="sx sx-cta"');
      expect(html).toContain("<h2>Become a partner</h2>");
      const names = [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map((match) => match[1]);
      expect(names).toEqual(["Rootline Supply", "Acme Seeds"]);
      const financial = page("partners/financial/index.html");
      expect([...financial.matchAll(/<h3>([^<]+)<\/h3>/g)].map((match) => match[1])).toEqual([
        "Acme Bank",
        "Rootline Supply"
      ]);
    });
  });

  describe("plugins", () => {
    it("pages the newest-first list of imported articles through the Pagination plugin", () => {
      const build = PluginBuild.create({
        configText: JSON.stringify({
          version: 1,
          plugins: {
            pagination: {
              enabled: true,
              settings: {
                pageSize: 4,
                groups: [{ id: "news", title: "News", match: "all", base: "/news" }]
              }
            }
          }
        }),
        readFile: () => null
      });
      if (!build) throw new Error("expected a plugin build");
      for (const { path, html } of pageFiles(result)) {
        if (path.startsWith("articles/")) build.page(path, html);
      }
      const generated = new Map(build.finish().map((file) => [file.path, String(file.body)]));
      const first = generated.get("news/index.html") ?? "";
      const second = generated.get("news/page/2/index.html") ?? "";
      expect(first).toContain("The seed-starting routine every beginner needs");
      expect(first).toContain('rel="next"');
      expect(second).toContain("Garden of the month");
      expect(second).not.toContain("The seed-starting routine every beginner needs");
    });
  });

  it("is repeatable, and keeps the derived section templates without sampling again", async () => {
    const harness = groupHarness();
    const first = await harness.run();
    const before = harness.site.requests.length;
    const second = await harness.run({}, { previous: previousFrom(first) });
    expect(
      harness.site.requests.slice(before).filter((url) => url.startsWith(FIXTURE_SITE))
    ).toEqual([]);
    const left = fileMap(first);
    const right = fileMap(second);
    expect([...right.keys()].sort()).toEqual([...left.keys()].sort());
    for (const [path, body] of left) {
      if (path === ".flagstage/contentful/state.json" || path.endsWith("report.json")) continue;
      expect(decoder.decode(right.get(path)), path).toBe(decoder.decode(body));
    }
    expect([...left.keys()].filter((path) => path.startsWith("_templates/cf-embed-"))).toContain(
      "_templates/cf-embed-accordion.html"
    );
  });

  it("uses a changed section template on the next import", async () => {
    const harness = groupHarness();
    const first = await harness.run();
    const edited = fileMap(first);
    edited.set(
      "_templates/cf-embed-basicCta.html",
      new TextEncoder().encode('<aside class="edited">{{cf.title}}</aside>')
    );
    const second = await harness.run({}, { previous: async (path) => edited.get(path) ?? null });
    expect(textOf(second, "sections/partners-overview/index.html")).toContain(
      '<aside class="edited">Become a partner</aside>'
    );
  });

  it("has no unbound placeholder in a plain template made from the content model", async () => {
    const plain = await groupHarness().run({ templateSamples: 0 });
    for (const { path, html } of pageFiles(plain)) {
      expect(html, path).not.toMatch(/\{\{\{?cf\./);
      expect(html, path).not.toContain("<!--cf:");
    }
    const event = textOf(plain, "events/summer-open/index.html");
    expect(event).toContain("Lakeside Garden Club");
    expect(event).toContain("Related stories");
    expect(event).toContain('class="cf-link-card"');
    expect(event).toContain("Acme Seeds");
    expect(plain.report.plugins.filter((item) => item.kind === "unbound-placeholder")).toEqual([]);
    const template = textOf(plain, "_templates/cf-eventPage.html");
    expect(unboundPaths(template, {})).toContain("title");
  });
});
