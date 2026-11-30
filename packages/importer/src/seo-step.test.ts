import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PLUGINS_PATH, emptyAssetMap, parsePluginsFile } from "@flagstage/plugins";
import { buildSite } from "@flagstage/sitebuild";

import { discoverForImport } from "./discovery";
import { extractSharedBlocks } from "./extract";
import { IMPORT_HTML_STEPS, runHtmlSteps } from "./html-steps";
import type { CapturedFile, ImportResult } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();

const SOURCE = "https://www.example.com";
const PARAGRAPH =
  "The harbor opens at six every morning, and the first ferry leaves for the island at seven sharp.";

const LD =
  '<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"Kept as written"}</script>';

const html = (head: string, body: string) =>
  `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;

const PAGES: Record<string, string> = {
  "index.html": html(
    `<title>Acme Harbor</title><link rel="canonical" href="${SOURCE}/">`,
    `<h1>Acme Harbor</h1><p>${PARAGRAPH}</p>`
  ),
  "news/kept/index.html": html(
    `<title>Kept title</title><meta name="description" content="Kept description"><link rel="canonical" href="${SOURCE}/news/kept/">${LD}`,
    `<h1>Another heading</h1><p>${PARAGRAPH}</p>`
  ),
  "visit/hours/index.html": html("", `<h1>Harbor hours</h1><p>${PARAGRAPH}</p>`),
  "about/index.html": html(
    '<meta name="robots" content="noindex">',
    `<h1>About us</h1><p>${PARAGRAPH}</p>`
  )
};

function file(path: string, text: string): CapturedFile {
  return { path, body: enc.encode(text), contentType: "text/html" };
}

function result(): ImportResult {
  const pages = Object.entries(PAGES).map(([path, text]) => file(path, text));
  return {
    pages,
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
}

function imported(): ImportResult {
  const found = discoverForImport(result(), { importer: "crawl", sourceUrl: `${SOURCE}/` });
  return runHtmlSteps(
    found.result,
    { sourceUrl: SOURCE, assets: emptyAssetMap(), canMakeVariants: false },
    IMPORT_HTML_STEPS
  );
}

const textOf = (out: ImportResult, path: string) =>
  dec.decode(out.pages.find((item) => item.path === path)?.body ?? new Uint8Array());

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

describe("SEO in an import", () => {
  it("keeps the titles, descriptions, canonicals, robots tags, and structured data of the source", () => {
    const out = imported();
    expect(textOf(out, "index.html")).toBe(
      html(
        `<title>Acme Harbor</title><link rel="canonical" href="${SOURCE}/"><meta name="description" content="${PARAGRAPH}">\n<meta property="og:title" content="Acme Harbor">\n<meta property="og:description" content="${PARAGRAPH}">\n<meta property="og:type" content="website">\n`,
        `<h1>Acme Harbor</h1><p>${PARAGRAPH}</p>`
      )
    );
    const kept = textOf(out, "news/kept/index.html");
    expect(kept).toContain("<title>Kept title</title>");
    expect(kept).toContain('<meta name="description" content="Kept description">');
    expect(kept).toContain(`<link rel="canonical" href="${SOURCE}/news/kept/">`);
    expect(kept).toContain(LD);
    expect(kept.match(/name="description"/g)).toHaveLength(1);
    expect(kept.match(/<title>/g)).toHaveLength(1);
    expect(kept.match(/ld\+json/g)).toHaveLength(1);
    expect(textOf(out, "about/index.html")).toContain('<meta name="robots" content="noindex">');
    expect(textOf(out, "about/index.html")).not.toContain("og:");
  });

  it("fills a title, a description, and the Open Graph tags where the source had none", () => {
    const filled = textOf(imported(), "visit/hours/index.html");
    expect(filled).toContain("<title>Harbor hours</title>");
    expect(filled).toContain(`<meta name="description" content="${PARAGRAPH}">`);
    expect(filled).toContain('<meta property="og:title" content="Harbor hours">');
    expect(filled).toContain('<meta property="og:type" content="website">');
  });

  it("writes nothing that depends on the site's address into the pages", () => {
    const out = imported();
    for (const path of Object.keys(PAGES)) {
      const text = textOf(out, path);
      if (path !== "index.html" && path !== "news/kept/index.html") {
        expect(text).not.toContain("canonical");
      }
      expect(text).not.toContain("og:url");
      expect(text).not.toContain("twitter:");
    }
    expect(textOf(out, "visit/hours/index.html")).not.toContain("ld+json");
  });

  it("learns the live address from the source's canonical links", () => {
    const out = imported();
    const entry = parsePluginsFile(textOf(out, PLUGINS_PATH)).plugins.seo;
    expect(entry?.enabled).toBe(true);
    expect(entry?.settings).toMatchObject({ origin: SOURCE, productionHosts: ["www.example.com"] });
  });

  it("is left alone when the site turns SEO off, and when its settings do not parse", () => {
    const base = result();
    const run = (plugins: string) =>
      runHtmlSteps(
        {
          ...base,
          pages: [
            ...base.pages,
            { ...file(PLUGINS_PATH, plugins), contentType: "application/json" }
          ]
        },
        { sourceUrl: SOURCE, assets: emptyAssetMap(), canMakeVariants: false },
        IMPORT_HTML_STEPS
      );
    const off = run(JSON.stringify({ version: 1, plugins: { seo: { enabled: false } } }));
    expect(textOf(off, "visit/hours/index.html")).toBe(PAGES["visit/hours/index.html"]);
    const bad = run(
      JSON.stringify({ version: 1, plugins: { seo: { settings: { origin: "no" } } } })
    );
    expect(textOf(bad, "visit/hours/index.html")).toBe(PAGES["visit/hours/index.html"]);
  });

  it("is the same when it runs a second time", () => {
    const first = imported();
    const again = runHtmlSteps(
      first,
      { sourceUrl: SOURCE, assets: emptyAssetMap(), canMakeVariants: false },
      IMPORT_HTML_STEPS
    );
    for (const path of Object.keys(PAGES)) expect(textOf(again, path)).toBe(textOf(first, path));
  });

  it("publishes the rest from the settings: canonicals, sitemap, robots, and structured data", () => {
    const out = imported();
    const root = mkdtempSync(join(tmpdir(), "import-seo-"));
    roots.push(root);
    const src = join(root, "src");
    const built = join(root, "out");
    for (const item of out.pages) {
      const abs = join(src, item.path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, item.body);
    }
    buildSite({ sourceDir: src, outputDir: built });
    const read = (path: string) => readFileSync(join(built, path), "utf8");

    const hours = read("visit/hours/index.html");
    expect(hours).toContain(`<link rel="canonical" href="${SOURCE}/visit/hours/">`);
    expect(hours).toContain(`<meta property="og:url" content="${SOURCE}/visit/hours/">`);
    expect(hours).toContain("BreadcrumbList");
    expect(read("news/kept/index.html")).toContain("Kept as written");
    expect(read("news/kept/index.html").match(/rel="canonical"/g)).toHaveLength(1);
    expect(read("index.html")).toContain('"@type":"WebSite"');

    const sitemap = read("sitemap.xml");
    expect(sitemap).toContain(`<loc>${SOURCE}/visit/hours/</loc>`);
    expect(sitemap).toContain(`<loc>${SOURCE}/news/kept/</loc>`);
    expect(sitemap).not.toContain("/about/");
    expect(read("robots.txt")).toContain(`Sitemap: ${SOURCE}/sitemap.xml`);
  });

  it("runs after shared blocks leave the pages, and never repeats a tag a shared block carries", () => {
    const shared =
      '<meta name="description" content="Acme Harbor, ferries and moorings since 1904"><meta property="og:type" content="website"><meta name="twitter:card" content="summary">';
    const pages = Array.from({ length: 8 }, (_, i) =>
      file(
        `p${i}/index.html`,
        html(
          shared,
          `<header><a href="/">Home</a> <a href="/visit/">Visit</a></header><main><h1>Page ${i}</h1><p>${PARAGRAPH} ${i}</p></main><footer>Acme Harbor footer</footer>`
        )
      )
    );
    const base = result();
    const extracted = extractSharedBlocks({ ...base, pages });
    const includes = extracted.pages.filter((item) => item.path.startsWith("_inc/"));
    expect(includes.length).toBeGreaterThan(0);
    const stepped = runHtmlSteps(
      extracted,
      { sourceUrl: SOURCE, assets: emptyAssetMap(), canMakeVariants: false },
      IMPORT_HTML_STEPS
    );
    const root = mkdtempSync(join(tmpdir(), "import-seo-shared-"));
    roots.push(root);
    const src = join(root, "src");
    const built = join(root, "out");
    for (const item of stepped.pages) {
      const abs = join(src, item.path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, item.body);
    }
    buildSite({ sourceDir: src, outputDir: built });
    for (let i = 0; i < 8; i += 1) {
      const out = readFileSync(join(built, `p${i}/index.html`), "utf8");
      expect(out.match(/name="description"/g)).toHaveLength(1);
      expect(out.match(/property="og:type"/g)).toHaveLength(1);
      expect(out.match(/name="twitter:card"/g)).toHaveLength(1);
      expect(out).toContain(`<title>Page ${i}</title>`);
    }
  });
});
