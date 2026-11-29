import { describe, expect, it } from "vitest";

import { ContentfulConfigError } from "./config";
import { createContentfulImporter } from "./importer";
import { dryRun, formatDryRun, inspectSpace } from "./dryrun";
import { fileMap, harness, previousFrom, storyPaths, textOf } from "./fixtures/harness";
import { FIXTURE_SITE, FIXTURE_SPACE } from "./fixtures";
import { STATE_PATH } from "./state";
import type { Entry } from "./types";

const noSleep = async () => undefined;

describe("sample limits", () => {
  it("imports up to N entries per content type, newest first", async () => {
    const { run } = harness({ space: { stories: 12 } });
    const result = await run({ sampleLimit: 5 });
    expect(storyPaths(result)).toHaveLength(5);
    const collection = JSON.parse(textOf(result, ".flagstage/contentful/collections/story.json"));
    expect(collection.items).toHaveLength(5);
    const newest = collection.items.map((item: { id: string }) => item.id).sort();
    expect(newest).toEqual(["story0001", "story0002", "story0003", "story0004", "story0005"]);
    expect(result.pages.some((file) => file.path === "pga-of-america/about/index.html")).toBe(true);
  });

  it("lets one type override the default, and null means no limit", async () => {
    const { run } = harness({ space: { stories: 12 } });
    const result = await run({
      sampleLimit: 2,
      contentTypes: {
        story: { urlPattern: "/story/{slug}", limit: 4 },
        page: { urlPattern: "/pga-of-america/{slug}", limit: null },
        customPage: { urlPattern: "/{route}/{slug}" }
      }
    });
    expect(storyPaths(result)).toHaveLength(4);
    const pages = result.pages.filter((file) => file.path.startsWith("pga-of-america/"));
    expect(pages).toHaveLength(3);
    const custom = result.pages.filter(
      (file) => file.path.startsWith("partner/") || file.path.startsWith("golf-venture-fund/")
    );
    expect(custom).toHaveLength(2);
  });

  it("can take the oldest entries instead", async () => {
    const { run } = harness({ space: { stories: 12 } });
    const result = await run({ sampleLimit: 3, sampleOrder: "oldest" });
    const ids = JSON.parse(textOf(result, ".flagstage/contentful/collections/story.json"))
      .items.map((item: { id: string }) => item.id)
      .sort();
    expect(ids).toEqual(["story0010", "story0011", "story0012"]);
  });

  it("imports every entry when there is no limit", async () => {
    const { run } = harness({ space: { stories: 12 } });
    expect(storyPaths(await run())).toHaveLength(12);
  });

  it("does not import entries whose type is left out", async () => {
    const { run } = harness({ space: { stories: 4 } });
    const result = await run({
      contentTypes: { story: { urlPattern: "/story/{slug}" }, page: { include: false } }
    });
    expect(result.pages.some((file) => file.path.startsWith("pga-of-america/"))).toBe(false);
  });
});

describe("pages", () => {
  it("writes each entry at its URL pattern and binds fields into a derived template", async () => {
    const { run } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    const page = textOf(result, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html");
    expect(page).toContain(
      '<h1 class="story__headline">Scheffler holds off the field at Kapalua</h1>'
    );
    expect(page).toContain(
      'class="story__dek">Scottie Scheffler closed with a 66 to win by two shots.'
    );
    expect(page).toContain('<time datetime="2026-11-19T15:00:00.000Z">November 19, 2026</time>');
    expect(page).toContain('"headline":"Scheffler holds off the field at Kapalua"');
    expect(page).toContain('src="/assets/contentful/asset002/hero-2.jpg"');
    expect(page).toContain("story__hero-img");
    const template = textOf(result, "_templates/cf-story.html");
    expect(template).toContain("{{cf.title}}");
    expect(template).toContain("{{{cf.body}}}");
    expect(template).toContain("<!--cf:each tags-->");
    expect(template).toContain("{{cf.image.src}}");
    expect(page).not.toContain("{{");
  });

  it("repeats list rows, so every story shows its own tags and none of the sample's", async () => {
    const { run } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    const tags = (path: string) =>
      [...textOf(result, path).matchAll(/story__tag"><a href="[^"]*">([^<]*)</g)].map(
        (match) => match[1]
      );
    expect(tags("story/scheffler-holds-off-the-field-at-kapalua-1/index.html")).toEqual([
      "PGA Championship",
      "Instruction"
    ]);
    expect(tags("story/inside-the-pga-championship-setup-2/index.html")).toEqual([
      "Instruction",
      "Junior Golf"
    ]);
    expect(textOf(result, "story/inside-the-pga-championship-setup-2/index.html")).toContain(
      "/tags/junior-golf"
    );
  });

  it("renders rich text, embedded entries, and embedded assets", async () => {
    const { run } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    const page = textOf(result, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html");
    expect(page).toContain("<strong>This is the full report.</strong>");
    expect(page).toContain("<h2>What happened</h2>");
    expect(page).toContain('<a href="https://www.pgatour.com/leaderboard">the leaderboard</a>');
    expect(page).toContain("<blockquote><p>You never really master the short game.");
    expect(page).toContain("<th>Player</th>");
    expect(page).toContain('<a href="https://www.pgamagazine.com/subscribe">Subscribe</a>');
    expect(page).toContain(
      '<a href="/story/scheffler-holds-off-the-field-at-kapalua-1">our opening report</a>'
    );
    expect(page).toContain('width="1600" height="900"');
    const guide = textOf(result, "pga-of-america/about/index.html");
    expect(guide).toContain(
      '<a href="/assets/contentful/assetPdf/partner-guide.pdf">Partner guide</a>'
    );
    expect(guide).toContain("<table><tbody><tr><th><p>Program</p></th>");
  });

  it("renders sections of a page from their own content types", async () => {
    const { run } = harness();
    const result = await run();
    const page = textOf(result, "partner/golf-industry/index.html");
    expect(page).toContain("Become a partner");
    expect(page).toContain("The partnership grew our programs.");
    expect(page).toContain("Frequently asked questions");
    expect(page).toContain("PGA Coach");
    expect(page).toContain("Junior Golf");
    const other = textOf(result, "golf-venture-fund/overview/index.html");
    expect(other).toContain("Golf Venture Fund overview");
    expect(other).not.toContain("Become a partner");
  });

  it("links to pages outside the sample on the live site", async () => {
    const { run } = harness({ space: { stories: 12 } });
    const result = await run({ sampleLimit: 3 });
    const page = textOf(result, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html");
    expect(page).toContain(`${FIXTURE_SITE}/story/`);
  });

  it("resolves the chosen locale and its fallback", async () => {
    const { run } = harness({ space: { stories: 4 } });
    const spanish = await run({ locale: "es" });
    expect(
      textOf(spanish, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html")
    ).toContain("Scheffler holds off the field at Kapalua (es)");
    expect(textOf(spanish, "story/how-to-read-a-green-like-a-tour-caddie-3/index.html")).toContain(
      "How to read a green like a tour caddie"
    );
    const english = await run();
    expect(
      textOf(english, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html")
    ).not.toContain("(es)");
  });

  it("rejects a locale the space does not have", async () => {
    const { run } = harness();
    await expect(run({ locale: "fr" })).rejects.toThrow(/not in this space/);
  });
});

describe("templates from public pages", () => {
  it("samples published pages per type and records where they came from", async () => {
    const { run, site } = harness({ space: { stories: 8 } });
    await run({ sampleLimit: 8, templateSamples: 3 });
    const fetched = site.requests.filter((url) => url.includes("/story/"));
    expect(fetched).toHaveLength(3);
    expect(new Set(fetched).size).toBe(3);
  });

  it("does not copy values that differ page to page", async () => {
    const { run } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    const template = textOf(result, "_templates/cf-story.html");
    expect(template).not.toContain("Participation among players");
    expect(template).not.toContain("hero-2.jpg");
    const page = textOf(result, "story/how-to-read-a-green-like-a-tour-caddie-3/index.html");
    expect(page).toContain("Three habits that save strokes on every putt.");
    expect(page).not.toContain("Scottie Scheffler closed with a 66");
  });

  it("leaves lists of other pages and players to plugins instead of copying the sample's", async () => {
    const { run } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    const template = textOf(result, "_templates/cf-story.html");
    expect(template).not.toContain("story__more-list");
    expect(template).toContain('data-flagstage-area="template:related"');
    const areas = JSON.parse(textOf(result, ".flagstage/contentful/areas.json")).areas;
    expect(
      areas.some(
        (area: { kind: string; origin: string }) =>
          area.kind === "related" && area.origin === "template"
      )
    ).toBe(true);
    expect(result.report.plugins.some((item) => item.kind === "related")).toBe(false);
  });

  it("hands each page to plugin discovery with the entry it came from", async () => {
    const { run } = harness({ space: { stories: 4 } });
    const result = await run({ sampleLimit: 4 });
    const page = result.pages.find(
      (file) => file.path === "story/scheffler-holds-off-the-field-at-kapalua-1/index.html"
    );
    expect(page?.source?.kind).toBe("contentful.entry");
    expect(page?.source?.data).toMatchObject({
      sys: { contentType: "story" },
      fields: { title: "Scheffler holds off the field at Kapalua" }
    });
    const meta = result.pages.filter((file) => file.path.startsWith(".flagstage/"));
    expect(meta.every((file) => file.source === undefined)).toBe(true);
  });

  it("binds a list of the entry's own references as repeated rows", async () => {
    const { run } = harness({ space: { stories: 8 }, site: { more: "referenced" } });
    const result = await run({ sampleLimit: 8 });
    const template = textOf(result, "_templates/cf-story.html");
    expect(template).toContain("<!--cf:each recommended.articlesCollection-->");
    expect(template).not.toContain('data-flagstage-area="template:related"');
    const page = textOf(result, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html");
    expect(page).toContain(
      '<a href="/story/inside-the-pga-championship-setup-2">Inside the PGA Championship setup</a>'
    );
  });

  it("marks embeds in rich text as areas with their fields as config", async () => {
    const { run } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    const page = textOf(result, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html");
    expect(page).toContain('data-flagstage-area="consent-script:social1"');
    expect(page).toContain("embedsocial-hashtag");
    const areas = JSON.parse(textOf(result, ".flagstage/contentful/areas.json")).areas;
    const embed = areas.find((area: { id: string }) => area.id === "consent-script:social1");
    expect(embed.config.provider).toBe("embedsocial");
  });

  it("falls back to a plain template when the public page is not there", async () => {
    const { run } = harness({
      space: { stories: 4 },
      site: {
        missing: [
          "/story/scheffler-holds-off-the-field-at-kapalua-1",
          "/story/inside-the-pga-championship-setup-2",
          "/story/how-to-read-a-green-like-a-tour-caddie-3",
          "/story/junior-golf-numbers-keep-climbing-4"
        ]
      }
    });
    const result = await run();
    const page = textOf(result, "story/inside-the-pga-championship-setup-2/index.html");
    expect(page).toContain("<h1>Inside the PGA Championship setup</h1>");
    expect(page).toContain('type="application/ld+json"');
    expect(page).toContain("<main>");
    expect(
      result.report.plugins.some(
        (item) => item.kind === "template" && /plain template/.test(item.detail)
      )
    ).toBe(true);
    const state = JSON.parse(textOf(result, STATE_PATH));
    expect(state.templates.story.origin).toBe("fallback");
  });

  it("does not sample a page behind a login", async () => {
    const { run } = harness({
      space: { stories: 4 },
      site: {
        gated: [
          "/story/scheffler-holds-off-the-field-at-kapalua-1",
          "/story/inside-the-pga-championship-setup-2",
          "/story/how-to-read-a-green-like-a-tour-caddie-3",
          "/story/junior-golf-numbers-keep-climbing-4"
        ]
      }
    });
    const result = await run();
    const state = JSON.parse(textOf(result, STATE_PATH));
    expect(state.templates.story.origin).toBe("fallback");
    expect(textOf(result, "_templates/cf-story.html")).not.toContain("password");
  });

  it("skips sampling when templateSamples is 0", async () => {
    const { run, site } = harness({ space: { stories: 3 } });
    await run({ templateSamples: 0 });
    expect(site.requests.filter((url) => url.startsWith(FIXTURE_SITE))).toEqual([]);
  });

  it("brings the sampled pages' stylesheets and scripts into the site", async () => {
    const { run } = harness({ space: { stories: 3 } });
    const result = await run();
    const assets = result.assets.map((file) => file.path);
    expect(assets).toContain("_next/static/css/app.css");
    expect(assets).toContain("site.js");
    expect(textOf(result, "story/scheffler-holds-off-the-field-at-kapalua-1/index.html")).toContain(
      '<link rel="stylesheet" href="/_next/static/css/app.css">'
    );
  });

  it("leaves out the client runtime of a Next.js page, which would redraw the wrong content", async () => {
    const { run } = harness({ space: { stories: 4 }, site: { next: true } });
    const result = await run();
    const template = textOf(result, "_templates/cf-story.html");
    expect(template).not.toContain("__NEXT_DATA__");
    expect(template).not.toContain("/_next/static/chunks/");
    expect(template).toContain('<script src="/site.js"></script>');
    expect(result.assets.some((file) => file.path.startsWith("_next/static/chunks/"))).toBe(false);
    expect(result.assets.map((file) => file.path)).toContain("_next/static/css/app.css");
    for (const file of result.pages.filter((item) => item.path.startsWith("story/"))) {
      expect(new TextDecoder().decode(file.body)).not.toContain("__NEXT_DATA__");
    }
    expect(result.report.plugins.some((item) => item.kind === "client-runtime")).toBe(true);
  });
});

describe("assets", () => {
  it("rehosts each referenced file once under a stable path", async () => {
    const { run, site } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    const paths = result.assets
      .map((file) => file.path)
      .filter((path) => path.startsWith("assets/contentful/"));
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toContain("assets/contentful/asset001/hero-1.jpg");
    const downloads = site.requests.filter((url) => url.includes("images.ctfassets.net"));
    expect(new Set(downloads).size).toBe(downloads.length);
  });

  it("does not import an embargoed asset", async () => {
    const { run } = harness({ space: { stories: 8 } });
    const result = await run({ sampleLimit: 8 });
    expect(result.assets.some((file) => file.path.includes("assetEmbargo"))).toBe(false);
    expect(textOf(result, "story/inside-the-pga-championship-setup-2/index.html")).not.toContain(
      "assetEmbargo"
    );
    expect(
      result.report.plugins.some((item) => item.kind === "asset" && /embargoed/.test(item.detail))
    ).toBe(true);
  });

  it("keeps Contentful URLs and adds srcset widths in link mode", async () => {
    const { run } = harness({ space: { stories: 3 } });
    const result = await run({ assets: "link" });
    expect(result.assets.some((file) => file.path.startsWith("assets/contentful/"))).toBe(false);
    const page = textOf(result, "story/how-to-read-a-green-like-a-tour-caddie-3/index.html");
    expect(page).toContain("https://images.ctfassets.net/56u5qdsjym8c/");
  });

  it("reports a file that did not download and keeps the page", async () => {
    const { run, site } = harness({ space: { stories: 3 } });
    const result = await run(
      {},
      {
        fetchPage: async (url) =>
          url.includes("asset002")
            ? { status: 404, body: new Uint8Array(), contentType: "" }
            : site.fetchPage(url)
      }
    );
    expect(result.report.missingAssets).toContain("/assets/contentful/asset002/hero-2.jpg");
    expect(result.pages.some((file) => file.path.startsWith("story/"))).toBe(true);
  });
});

describe("secrets and errors", () => {
  it("sends the token in a header, never in a URL, and never writes it to the result", async () => {
    const { run, mock } = harness({ space: { stories: 4 } });
    const result = await run();
    expect(mock.requests.length).toBeGreaterThan(3);
    for (const request of mock.requests) {
      expect(request.url).not.toContain(mock.token);
      expect(request.authorization).toBe(`Bearer ${mock.token}`);
    }
    const everything = [
      ...result.pages.map((file) => new TextDecoder().decode(file.body)),
      ...result.assets.map((file) => new TextDecoder().decode(file.body)),
      JSON.stringify(result.report),
      JSON.stringify(result.stats)
    ].join("\n");
    expect(everything).not.toContain(mock.token);
  });

  it("explains a rejected token without repeating it", async () => {
    const { run } = harness();
    const error = await run({}, { secrets: { accessToken: "wrong-token-value" } }).catch(
      (caught: Error) => caught
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/did not accept the access token/);
    expect((error as Error).message).not.toContain("wrong-token-value");
  });

  it("strips the token from a network error", async () => {
    const secret = "tok-1234567890abcdef";
    const importer = createContentfulImporter({
      fetch: async () => {
        throw new Error(`socket closed while sending Bearer ${secret}`);
      },
      sleep: noSleep
    });
    const { site } = harness();
    const error = await importer
      .run({
        sourceUrl: FIXTURE_SITE,
        appOrigin: "https://app.test",
        siteId: "s",
        caps: { maxPages: 10, maxDepth: 1, maxAssets: 10 },
        fetchPage: site.fetchPage,
        secrets: { accessToken: secret },
        config: { spaceId: FIXTURE_SPACE }
      })
      .catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("socket closed");
    expect((error as Error).message).not.toContain(secret);
  });

  it("needs a token", async () => {
    const { run } = harness();
    await expect(run({}, { secrets: {} })).rejects.toThrow(ContentfulConfigError);
  });

  it("needs a valid space ID", async () => {
    const { run } = harness();
    await expect(run({ spaceId: "bad space!" })).rejects.toThrow(/Invalid Contentful settings/);
  });

  it("waits out a rate limit and carries on", async () => {
    const { run, sleeps } = harness({ space: { stories: 3 }, mock: { rateLimit: 3 } });
    const result = await run();
    expect(storyPaths(result)).toHaveLength(3);
    expect(sleeps.filter((ms) => ms === 1000)).toHaveLength(3);
  });
});

describe("repeat imports", () => {
  it("writes the same paths and bytes when nothing changed", async () => {
    const { run } = harness({ space: { stories: 6 } });
    const first = await run({ sampleLimit: 6 });
    const second = await run({ sampleLimit: 6 }, { previous: previousFrom(first) });
    const left = fileMap(first);
    const right = fileMap(second);
    expect([...right.keys()].sort()).toEqual([...left.keys()].sort());
    for (const [path, body] of left) {
      if (path === STATE_PATH || path.endsWith("report.json")) continue;
      expect(new TextDecoder().decode(right.get(path))).toBe(new TextDecoder().decode(body));
    }
    expect(second.redirects).toEqual([]);
  });

  it("reuses the saved template, including a person's edits to it", async () => {
    const { run, site } = harness({ space: { stories: 4 } });
    const first = await run();
    const edited = new TextDecoder()
      .decode(fileMap(first).get("_templates/cf-story.html"))
      .replace("<footer", '<footer data-edited="yes"');
    const files = fileMap(first);
    files.set("_templates/cf-story.html", new TextEncoder().encode(edited));
    const before = site.requests.length;
    const second = await run({}, { previous: async (path) => files.get(path) ?? null });
    expect(textOf(second, "story/inside-the-pga-championship-setup-2/index.html")).toContain(
      'data-edited="yes"'
    );
    expect(site.requests.slice(before).filter((url) => url.includes("/story/"))).toEqual([]);
    const refreshed = await run(
      { refreshTemplates: true },
      { previous: async (path) => files.get(path) ?? null }
    );
    expect(textOf(refreshed, "story/inside-the-pga-championship-setup-2/index.html")).not.toContain(
      "data-edited"
    );
  });

  it("reads only changes through the Sync API on the second run", async () => {
    const { run, mock } = harness({ space: { stories: 6 } });
    const first = await run();
    expect(mock.requests.some((request) => request.url.includes("initial=true"))).toBe(true);
    const state = JSON.parse(textOf(first, STATE_PATH));
    expect(Object.keys(state.syncTokens)).toEqual(
      expect.arrayContaining(["Entry:story", "Entry:page", "Asset", "Deletion"])
    );

    const changed = structuredClone(mock.entries.get("story0003")) as Entry;
    changed.fields.title = { "en-US": "A new headline for story three" };
    changed.fields.slug = { "en-US": "a-new-slug-3" };
    changed.sys.updatedAt = "2026-11-25T00:00:00.000Z";
    mock.upsertEntry(changed);
    mock.deleteEntry("story0006");

    const before = mock.requests.length;
    const second = await run({}, { previous: previousFrom(first) });
    const delta = mock.requests.slice(before).map((request) => request.url);
    expect(delta.some((url) => url.includes("sync_token="))).toBe(true);
    expect(delta.some((url) => url.includes("initial=true"))).toBe(false);
    expect(
      delta.some((url) => url.includes("/entries?") && url.includes("content_type=story"))
    ).toBe(false);

    const paths = storyPaths(second);
    expect(paths).toContain("story/a-new-slug-3/index.html");
    expect(paths).not.toContain("story/how-to-read-a-green-like-a-tour-caddie-3/index.html");
    expect(paths.some((path) => path.includes("-6/"))).toBe(false);
    expect(paths).toHaveLength(5);
    expect(textOf(second, "story/a-new-slug-3/index.html")).toContain(
      "A new headline for story three"
    );
    expect(second.redirects).toEqual([
      {
        fromPath: "/story/how-to-read-a-green-like-a-tour-caddie-3",
        toPath: "/story/a-new-slug-3",
        source: "contentful"
      }
    ]);
  });

  it("starts over when the saved state is for another space", async () => {
    const { run, mock } = harness({ space: { stories: 3 } });
    const first = await run();
    const files = fileMap(first);
    const state = JSON.parse(new TextDecoder().decode(files.get(STATE_PATH)));
    state.spaceId = "otherspace";
    files.set(STATE_PATH, new TextEncoder().encode(JSON.stringify(state)));
    const before = mock.requests.length;
    await run({}, { previous: async (path) => files.get(path) ?? null });
    expect(
      mock.requests.slice(before).some((request) => request.url.includes("initial=true"))
    ).toBe(true);
  });

  it("does not use Sync for a limited type or the Preview API", async () => {
    const { run, mock } = harness({ space: { stories: 6 } });
    await run({ sampleLimit: 3 });
    expect(mock.requests.some((request) => request.url.includes("/sync"))).toBe(false);
    const again = harness({ space: { stories: 3 } });
    await again.run({ preview: true });
    expect(again.mock.requests.some((request) => request.url.includes("/sync"))).toBe(false);
  });

  it("falls back to skip and limit when the space ignores cursor pagination", async () => {
    const { run } = harness({ space: { stories: 7 }, mock: { cursor: false } });
    const result = await run({ sampleLimit: 7 });
    expect(storyPaths(result)).toHaveLength(7);
  });

  it("asks for fewer items when a page is too large", async () => {
    const { run, mock } = harness({ space: { stories: 9 }, mock: { maxItems: 4 } });
    const result = await run({ sampleLimit: 9 });
    expect(storyPaths(result)).toHaveLength(9);
    expect(mock.requests.some((request) => request.url.includes("limit=100"))).toBe(true);
  });
});

describe("paths", () => {
  it("keeps one page when two entries share a path, and says so", async () => {
    const { run, mock } = harness({ space: { stories: 3 } });
    const twin = structuredClone(mock.entries.get("story0002")) as Entry;
    twin.sys.id = "storyTwin";
    twin.sys.createdAt = "2026-01-01T00:00:00.000Z";
    twin.fields.slug = mock.entries.get("story0001")?.fields.slug as Entry["fields"][string];
    mock.upsertEntry(twin);
    const result = await run();
    const report = JSON.parse(textOf(result, ".flagstage/contentful/report.json"));
    expect(report.collisions).toHaveLength(1);
    expect(storyPaths(result)).toHaveLength(4);
  });

  it("skips an entry the URL pattern has no value for", async () => {
    const { run, mock } = harness({ space: { stories: 3 } });
    const bare = structuredClone(mock.entries.get("story0002")) as Entry;
    bare.sys.id = "storyBare";
    delete bare.fields.slug;
    mock.upsertEntry(bare);
    const result = await run();
    expect(storyPaths(result)).toHaveLength(3);
    expect(result.stats.skipped?.some((item) => item.path === "storyBare")).toBe(true);
  });
});

describe("blocks and data", () => {
  it("writes an element type as an include fragment", async () => {
    const { run } = harness({ space: { stories: 3 } });
    const result = await run({
      contentTypes: {
        story: { urlPattern: "/story/{slug}" },
        contentPromoBlock: { role: "element" }
      }
    });
    const fragment = textOf(result, "_inc/contentful/content-promo-block-promoStory.html");
    expect(fragment).toContain("Get the PGA Magazine");
  });

  it("indexes every imported type for plugins", async () => {
    const { run } = harness({ space: { stories: 3 } });
    const result = await run({
      contentTypes: { story: { urlPattern: "/story/{slug}" }, tag: { role: "data" } }
    });
    const tags = JSON.parse(textOf(result, ".flagstage/contentful/collections/tag.json"));
    expect(tags.role).toBe("data");
    expect(tags.items.map((item: { title: string }) => item.title)).toContain("Instruction");
  });

  it("reports progress as pages are written", async () => {
    const { run } = harness({ space: { stories: 6 } });
    const stages: string[] = [];
    const result = await run(
      {},
      { onProgress: (progress) => void stages.push(progress.stage ?? "") }
    );
    expect(stages[0]).toBe("discovering");
    expect(stages).toContain("rewriting");
    expect(result.stats.pages).toBe(storyPaths(result).length + 3 + 2 + 1);
  });
});

describe("dry run", () => {
  it("reports what would be imported per type without writing", async () => {
    const { mock, site, importer } = harness({ space: { stories: 12 } });
    void importer;
    const report = await dryRun(
      {
        spaceId: FIXTURE_SPACE,
        sampleLimit: 5,
        contentTypes: {
          story: { urlPattern: "/story/{slug}" },
          page: { urlPattern: "/pga-of-america/{slug}", limit: null },
          nope: {}
        }
      },
      mock.token,
      { sourceUrl: FIXTURE_SITE, fetchPage: site.fetchPage, fetch: mock.fetch, sleep: noSleep }
    );
    const story = report.types.find((type) => type.id === "story");
    expect(story).toMatchObject({
      role: "page",
      available: 12,
      limit: 5,
      willImport: 5,
      via: "query"
    });
    expect(story?.examples[0]).toMatchObject({
      path: "/story/scheffler-holds-off-the-field-at-kapalua-1",
      status: 200
    });
    const page = report.types.find((type) => type.id === "page");
    expect(page).toMatchObject({ available: 3, limit: null, willImport: 3, via: "sync" });
    expect(report.unknownTypes).toEqual(["nope"]);
    expect(report.totals.pages).toBe(8);
    expect(formatDryRun(report)).toContain("story (page): 5 of 12 (up to 5), read by query");
    expect(mock.requests.some((request) => request.url.includes("/sync"))).toBe(false);
  });

  it("lists every content type with an inferred role for the admin form", async () => {
    const { mock } = harness({ space: { stories: 4 } });
    const inspected = await inspectSpace({ spaceId: FIXTURE_SPACE }, mock.token, {
      fetch: mock.fetch,
      sleep: noSleep
    });
    const roles = Object.fromEntries(inspected.types.map((type) => [type.id, type.role]));
    expect(roles).toMatchObject({
      story: "page",
      page: "page",
      customPage: "page",
      storiesPage: "page",
      event: "page",
      tour: "page",
      person: "data",
      tag: "data",
      contentPromoBlock: "element",
      navigationMainRefresh: "element",
      footerRefresh: "element",
      pullQuote: "element",
      table: "element"
    });
    expect(inspected.types.find((type) => type.id === "story")?.available).toBe(4);
    expect(inspected.types.find((type) => type.id === "story")?.urlPattern).toBe("/story/{slug}");
    expect(inspected.locales.map((locale) => locale.code)).toEqual(["en-US", "es"]);
  });
});
