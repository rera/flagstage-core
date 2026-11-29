import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  PLUGINS_PATH,
  parsePluginsFile,
  serializePluginsFile,
  type PluginsFile
} from "@flagstage/plugins";
import { buildSite } from "@flagstage/sitebuild";

import { FIXTURE_SITE } from "./contentful/fixtures";
import { harness, storyPaths } from "./contentful/fixtures/harness";
import { discoverForImport } from "./discovery";
import { publicImporter } from "./importers/public";
import { wordpressImporter } from "./importers/wordpress";
import type { ImportOptions } from "./interface";
import type { ImportResult, PageFetch } from "./types";

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const root = mkdtempSync(join(tmpdir(), "flagstage-content-index-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let runs = 0;

const ORIGIN = "https://www.example.test";

const POSTS = [
  {
    slug: "putting-basics",
    title: "Putting basics",
    date: "2026-01-10",
    section: "Instruction",
    tags: "putting"
  },
  {
    slug: "chipping-drills",
    title: "Chipping drills",
    date: "2026-02-10",
    section: "Instruction",
    tags: "chipping"
  },
  { slug: "tour-recap", title: "Tour recap", date: "2026-03-10", section: "News", tags: "tour" },
  {
    slug: "club-fitting",
    title: "Club fitting",
    date: "2026-04-10",
    section: "Equipment",
    tags: "clubs"
  }
];

function postHtml(base: string, index: number): string {
  const post = POSTS[index] as (typeof POSTS)[number];
  const others = POSTS.filter((_, n) => n !== index).slice(0, 3);
  const ld = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: post.title,
    datePublished: post.date,
    articleSection: post.section,
    keywords: post.tags,
    author: { "@type": "Person", name: "Ada Park" }
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>${post.title}</title><script type="application/ld+json">${ld}</script></head>
<body><main><article><h1>${post.title}</h1><p>Text of ${post.title}.</p></article>
<div class="related-posts"><h3>Related posts</h3><ul class="related-list">${others
    .map(
      (other) => `<li class="related-item"><a href="${base}/${other.slug}/">${other.title}</a></li>`
    )
    .join("")}</ul></div></main></body></html>`;
}

function homeHtml(base: string): string {
  return `<!doctype html><html><head><title>Home</title></head><body><main>
<section class="featured"><h2>Top stories</h2><ol class="featured-list">${POSTS.slice(0, 3)
    .map((post) => `<li><a href="${base}/${post.slug}/">${post.title}</a></li>`)
    .join("")}</ol></section>
<nav>${POSTS.map((post) => `<a href="${base}/${post.slug}/">${post.title}</a>`).join(" ")}</nav>
</main></body></html>`;
}

function fetchFor(base: string, wordpress: boolean): PageFetch {
  const answers = new Map<string, { body: string; type: string }>();
  answers.set("/robots.txt", { body: "User-agent: *\nAllow: /", type: "text/plain" });
  answers.set("/", { body: homeHtml(base), type: "text/html" });
  POSTS.forEach((post, index) => {
    answers.set(`${base}/${post.slug}/`, { body: postHtml(base, index), type: "text/html" });
    answers.set(`${base}/${post.slug}`, { body: postHtml(base, index), type: "text/html" });
  });
  if (wordpress) {
    answers.set("/wp-json", { body: '{"namespaces":["wp/v2"]}', type: "application/json" });
    answers.set("/wp-sitemap.xml", {
      body: `<urlset>${POSTS.map((post) => `<url><loc>${ORIGIN}${base}/${post.slug}/</loc></url>`).join("")}</urlset>`,
      type: "application/xml"
    });
    answers.set("/wp-json/wp/v2/posts", {
      body: JSON.stringify(
        POSTS.map((post, index) => ({ id: index + 1, link: `${ORIGIN}${base}/${post.slug}/` }))
      ),
      type: "application/json"
    });
    answers.set("/wp-json/wp/v2/pages", { body: "[]", type: "application/json" });
  }
  return async (url) => {
    const found = answers.get(new URL(url).pathname);
    return found
      ? { status: 200, body: ENC.encode(found.body), contentType: found.type }
      : { status: 404, body: new Uint8Array(), contentType: "text/plain" };
  };
}

function options(fetchPage: PageFetch): ImportOptions {
  return {
    sourceUrl: ORIGIN,
    appOrigin: "https://app.test",
    siteId: "site-1",
    caps: { maxPages: 100, maxDepth: 2, maxAssets: 100 },
    fetchPage
  };
}

const CONFIG = JSON.stringify({
  version: 1,
  collections: {
    latest: { where: "type=article", limit: 3 },
    "from-instruction": { where: "category=instruction" }
  }
});

type Built = { read(path: string): string; files: string[]; plugins: PluginsFile };

/**
 * An editor sets up a hub on top of what an import handed over: curated pins,
 * a collections file, and a hub page with a curated, a related, and a listing block.
 */
function hubOn(imported: ImportResult, urls: string[]): Built {
  const handed = discoverForImport(imported, { importer: "fixture", sourceUrl: ORIGIN });
  runs += 1;
  const dir = join(root, `run-${runs}`);
  const files = new Map<string, Uint8Array>(
    [...handed.result.pages, ...handed.result.assets].map((file) => [file.path, file.body])
  );
  const config = parsePluginsFile(DEC.decode(files.get(PLUGINS_PATH) ?? ENC.encode("")));
  const found =
    (config.plugins.curated?.settings as { lists?: unknown[] } | undefined)?.lists ?? [];
  config.plugins.curated = {
    enabled: true,
    source: "manual",
    settings: { lists: [...found, { id: "hub", lead: urls[2], top: [urls[0], urls[1]] }] }
  };
  files.set(PLUGINS_PATH, ENC.encode(serializePluginsFile(config)));
  files.set(".flagstage/collections.json", ENC.encode(CONFIG));
  files.set(
    "hub/index.html",
    ENC.encode(`<!doctype html><html><head><title>Hub</title></head><body>
<div id="curated"><!--#collection source="curated" list="hub" -->{{#if slot.lead}}<h2 class="lead">{{title}}</h2>{{else}}<p class="top">{{title}}</p>{{/if}}
<!--#collection /--></div>
<div id="related"><!--#collection source="related" refs="${urls[3]}" --><a href="{{url}}">{{title}}</a> {{slot}}<!--#collection /--></div>
<div id="listing"><!--#collection name="latest" --><li>{{position}} {{title}} {{date}}{{#if author}} / {{author}}{{/if}}</li>
<!--#collection /--></div>
</body></html>`)
  );
  for (const [path, body] of files) {
    mkdirSync(dirname(join(dir, "src", path)), { recursive: true });
    writeFileSync(join(dir, "src", path), body);
  }
  buildSite({ sourceDir: join(dir, "src"), outputDir: join(dir, "out") });
  return {
    read: (path) => readFileSync(join(dir, "out", path), "utf8"),
    files: [...files.keys()],
    plugins: config
  };
}

function expectHub(built: Built, titles: { lead: string; top: [string, string]; related: string }) {
  const hub = built.read("hub/index.html");
  expect(hub).not.toContain("<!--#collection");
  const curated = /<div id="curated">([\s\S]*?)<\/div>/.exec(hub)?.[1] ?? "";
  expect(curated.replace(/\s+/g, " ").trim()).toBe(
    `<h2 class="lead">${titles.lead}</h2> <p class="top">${titles.top[0]}</p> <p class="top">${titles.top[1]}</p>`
  );
  expect(/<div id="related">([\s\S]*?)<\/div>/.exec(hub)?.[1]).toMatch(
    new RegExp(`${titles.related}</a> recommended`)
  );
  const listing = /<div id="listing">([\s\S]*?)<\/div>/.exec(hub)?.[1] ?? "";
  expect([...listing.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1])).toEqual([
    expect.stringMatching(/^1 /),
    expect.stringMatching(/^2 /),
    expect.stringMatching(/^3 /)
  ]);
}

const hrefs = (html: string) =>
  [...html.matchAll(/href="(\/[^"]*)"/g)].map((match) => match[1] ?? "");

async function importedSite(
  kind: "wordpress" | "public"
): Promise<{ result: ImportResult; urls: string[]; base: string }> {
  const base = kind === "wordpress" ? "/2026/blog" : "/blog";
  const importer = kind === "wordpress" ? wordpressImporter : publicImporter;
  const result = await importer.run(options(fetchFor(base, kind === "wordpress")));
  return { result, urls: POSTS.map((post) => `${base}/${post.slug}/`), base };
}

describe.each(["wordpress", "public"] as const)("the content index from a %s import", (kind) => {
  it("hands related lists to the Related plugin, and builds curated, related, and listing blocks", async () => {
    const { result, urls, base } = await importedSite(kind);
    expect(
      result.pages.some((page) => page.path === `${base.slice(1)}/putting-basics/index.html`)
    ).toBe(true);
    const built = hubOn(result, urls);
    expect(built.plugins.plugins.related).toMatchObject({ enabled: true, source: "import" });
    expect(built.files).toContain(".flagstage/skills/plugin-related/SKILL.md");

    const story = built.read(`${base.slice(1)}/putting-basics/index.html`);
    expect(story).toContain(
      '<div class="related-posts"><h3>Related posts</h3><ul class="related-list">'
    );
    expect(story).not.toContain("<!--#collection");
    expect(hrefs(story)).toEqual(
      expect.arrayContaining([
        `${base}/chipping-drills/`,
        `${base}/tour-recap/`,
        `${base}/club-fitting/`
      ])
    );
    expect(story).toContain(
      '<li class="related-item"><a href="' + `${base}/chipping-drills/">Chipping drills</a></li>`
    );

    expectHub(built, {
      lead: "Tour recap",
      top: ["Putting basics", "Chipping drills"],
      related: "Club fitting"
    });
    const listing = built.read("hub/index.html");
    expect(listing).toContain("1 Club fitting 2026-04-10 / Ada Park");
    expect(listing).toContain("3 Chipping drills 2026-02-10");
  });
});

describe("the content index from a Contentful import", () => {
  it("hands the stories' More stories lists to the Related plugin, and builds the hub blocks", async () => {
    const h = harness({ space: { stories: 8 }, site: { more: "referenced" } });
    const result = await h.run();
    const stories = storyPaths(result).map((path) => `/${path.replace(/index\.html$/, "")}`);
    expect(stories).toHaveLength(8);
    const built = hubOn(result, stories);
    expect(built.plugins.plugins.related).toMatchObject({ enabled: true, source: "import" });

    const first = built.read(storyPaths(result)[0] ?? "");
    expect(first).toContain('<ul class="story__more-list">');
    expect(first).toContain("<h2>More stories</h2>");
    expect(first).not.toContain("<!--#collection");
    const listed =
      [...first.matchAll(/<ul class="story__more-list">([\s\S]*?)<\/ul>/g)][0]?.[1] ?? "";
    const self = `/${(storyPaths(result)[0] ?? "").replace(/index\.html$/, "")}`;
    expect(hrefs(listed)).toHaveLength(2);
    expect(hrefs(listed).every((href) => stories.includes(href) && href !== self)).toBe(true);

    const hub = built.read("hub/index.html");
    expect(hub).not.toContain("<!--#collection");
    expect(hub).toContain(`<h2 class="lead">`);
    expect(hub.match(/<p class="top">/g)).toHaveLength(2);
    expect(hub).toMatch(/<div id="related">[\s\S]*recommended/);
    expect([...hub.matchAll(/<li>(\d) /g)].map((match) => match[1])).toEqual(["1", "2", "3"]);
    expect(FIXTURE_SITE).toBeTruthy();
  });
});
