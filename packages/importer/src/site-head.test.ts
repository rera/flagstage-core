import { describe, expect, it } from "vitest";

import {
  PLUGINS_PATH,
  PluginBuild,
  emptyAssetMap,
  parsePluginsFile,
  seoSettingsFrom
} from "@flagstage/plugins";

import { discoverForImport } from "./discovery";
import { extractSharedBlocks } from "./extract";
import { IMPORT_HTML_STEPS, runHtmlSteps } from "./html-steps";
import { mapSiteMetas } from "./site-metas";
import type { CapturedFile, ImportResult } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();

const SOURCE = "https://www.example.com";
const CHAT = '<script src="https://chat.vendor.example/widget.js" async data-site="abc"></script>';
const LOADER =
  "<script>(function(){var s=document.createElement('script');s.src='https://track.vendor.example/t.js';document.head.appendChild(s)})()</script>";
const GTM =
  "<script>(function(w,d,s,l,i){var j=d.createElement(s);j.src='https://www.googletagmanager.com/gtm.js?id='+i;d.head.appendChild(j)})(window,document,'script','dataLayer','GTM-ABC1234');</script>";
const LIBRARY = '<script src="https://cdn.jsdelivr.net/npm/lib@1/dist/lib.min.js"></script>';
const OWN_SCRIPT = '<script src="/js/site.js"></script>';
const BODY_WIDGET = '<script defer src="https://widget.vendor.example/body.js"></script>';
const SHARED_IMAGE = '<meta property="og:image" content="https://www.example.com/img/share.png">';

const SITE_HEAD_TAGS = [
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<link rel="icon" href="/favicon.ico">',
  '<link rel="preconnect" href="https://fonts.example.net">',
  '<link rel="stylesheet" href="/css/site.css">',
  '<meta property="og:type" content="website">',
  LIBRARY,
  OWN_SCRIPT
];

const PARAGRAPH =
  "The harbor opens at six every morning, and the first ferry leaves for the island at seven sharp.";

const paragraph = (n: number) => `${PARAGRAPH} This is page ${n}.`;

const NAV = '<nav><a href="/">Home</a><a href="/news/">News</a><a href="/visit/">Visit</a></nav>';
const FOOTER =
  '<div role="contentinfo"><p>Acme Harbor, 1 Quay Road</p><a href="/privacy/">Privacy</a><a href="/terms/">Terms</a></div>';
const HOURS =
  "<div><h2>Opening hours</h2><p>Open every day from six until late in the evening.</p></div>";
const PLAIN = "<div><p>Plain words that have no heading or name at all.</p></div>";
const PROMO =
  '<div id="seasonal-offer"><p>Book a winter crossing and get a free cup of tea.</p></div>';

function head(n: number, options: { image?: string; description?: boolean } = {}): string {
  const image = options.image ?? SHARED_IMAGE;
  return [
    '<meta charset="utf-8">',
    `<title>Page ${n}</title>`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    options.description === false ? "" : `<meta name="description" content="Page ${n} summary">`,
    `<link rel="canonical" href="${SOURCE}/p${n}/">`,
    '<link rel="icon" href="/favicon.ico">',
    '<link rel="preconnect" href="https://fonts.example.net">',
    '<link rel="stylesheet" href="/css/site.css">',
    '<meta property="og:site_name" content="Acme Harbor">',
    '<meta name="twitter:site" content="@acmeharbor">',
    image,
    '<meta property="og:type" content="website">',
    LIBRARY,
    CHAT,
    OWN_SCRIPT,
    LOADER,
    GTM,
    '<!-- <script src="https://old.vendor.example/x.js"></script> -->'
  ]
    .filter(Boolean)
    .join("\n");
}

function page(n: number, options: Parameters<typeof head>[1] = {}): string {
  return `<!doctype html><html lang="en"><head>\n${head(n, options)}\n</head><body>${NAV}<main><h1>Page ${n}</h1><p>${paragraph(n)}</p></main>${HOURS}${PLAIN}${PROMO}${FOOTER}${BODY_WIDGET}</body></html>`;
}

function file(path: string, text: string): CapturedFile {
  return { path, body: enc.encode(text), contentType: "text/html" };
}

function run(pages: Record<string, string>, existingPlugins?: unknown): ImportResult {
  const files = Object.entries(pages).map(([path, text]) => file(path, text));
  const base: ImportResult = {
    pages: files,
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: files.length, assets: 0 }
  };
  const found = discoverForImport(base, {
    importer: "crawl",
    sourceUrl: `${SOURCE}/`,
    ...(existingPlugins ? { existing: parsePluginsFile(JSON.stringify(existingPlugins)) } : {})
  });
  return runHtmlSteps(
    extractSharedBlocks(mapSiteMetas(found.result)),
    { sourceUrl: SOURCE, assets: emptyAssetMap(), canMakeVariants: false },
    IMPORT_HTML_STEPS
  );
}

const SITE: Record<string, string> = {
  "index.html": page(0),
  "p1/index.html": page(1),
  "p2/index.html": page(2),
  "p3/index.html": page(3),
  "p4/index.html": page(4, { image: '<meta property="og:image" content="/img/own.png">' }),
  "p5/index.html": page(5, { description: false })
};

const textOf = (out: ImportResult, path: string) =>
  dec.decode(out.pages.find((item) => item.path === path)?.body ?? new Uint8Array());

describe("the head of an imported site", () => {
  const out = run(SITE);
  const plugins = parsePluginsFile(textOf(out, PLUGINS_PATH));

  it("makes vendor scripts enabled custom tags and takes them out of every page", () => {
    const entry = plugins.plugins.tags;
    expect(entry).toMatchObject({ enabled: true, source: "import" });
    const settings = entry?.settings as {
      gtmContainerId: string;
      customTags: Array<{ src?: string; inline?: string; attrs?: Record<string, string> }>;
    };
    expect(settings.gtmContainerId).toBe("GTM-ABC1234");
    expect(settings.customTags).toHaveLength(3);
    expect(settings.customTags.map((tag) => tag.src ?? "inline")).toEqual([
      "https://chat.vendor.example/widget.js",
      "inline",
      "https://widget.vendor.example/body.js"
    ]);
    expect(settings.customTags[0]?.attrs).toEqual({ "data-site": "abc" });
    for (const path of Object.keys(SITE)) {
      const source = textOf(out, path).replace(/<!--[\s\S]*?-->/g, "");
      expect(source).not.toContain("vendor.example/");
      expect(source).not.toContain("googletagmanager");
    }
  });

  it("maps the shared site name, handle, and share image to SEO settings", () => {
    const settings = seoSettingsFrom(textOf(out, PLUGINS_PATH));
    expect(settings).toMatchObject({
      siteName: "Acme Harbor",
      twitterSite: "@acmeharbor",
      defaultImage: "https://www.example.com/img/share.png",
      preferDefaultImage: true
    });
    for (const path of Object.keys(SITE)) {
      const source = textOf(out, path);
      expect(source).not.toContain("og:site_name");
      expect(source).not.toContain("twitter:site");
      expect(source).not.toContain("/img/share.png");
    }
    expect(textOf(out, "p4/index.html")).toContain('content="/img/own.png"');
    expect(
      out.report.pluginClaims
        ?.filter((claim) =>
          ["Site name", "Twitter handle", "Default share image"].includes(claim.label ?? "")
        )
        .map((claim) => claim.label)
    ).toEqual(["Site name", "Twitter handle", "Default share image"]);
  });

  it("keeps the shared share image for imported pages that have content images of their own", () => {
    const include = textOf(out, "_inc/site-head.html");
    const build = PluginBuild.create({
      configText: textOf(out, PLUGINS_PATH),
      readFile: () => null
    });
    const share = (path: string, withImage: boolean) => {
      const html = textOf(out, path)
        .replace('<!--#include virtual="/_inc/site-head.html" -->', include)
        .replace("<main>", `<main>${withImage ? '<img src="/img/first.png" alt="First">' : ""}`);
      const built = build?.page(path, html) ?? "";
      return /<meta property="og:image" content="([^"]*)">/.exec(built)?.[1];
    };
    expect(share("p1/index.html", true)).toBe("https://www.example.com/img/share.png");
    expect(share("p2/index.html", false)).toBe("https://www.example.com/img/share.png");
    expect(share("p4/index.html", true)).toBe("/img/own.png");
  });

  it("does not change preferDefaultImage when a person already chose it", () => {
    const chosen = run(SITE, {
      version: 1,
      plugins: { seo: { enabled: true, source: "manual", settings: { preferDefaultImage: false } } }
    });
    const settings = seoSettingsFrom(textOf(chosen, PLUGINS_PATH));
    expect(settings).toMatchObject({
      defaultImage: "https://www.example.com/img/share.png",
      preferDefaultImage: false
    });
  });

  it("puts every other shared head tag in one include, and keeps each page's own", () => {
    const paths = out.pages.map((item) => item.path).filter((path) => path.startsWith("_inc/"));
    expect(paths.filter((path) => path.includes("head"))).toEqual(["_inc/site-head.html"]);
    expect(paths.filter((path) => path.startsWith("_inc/head-"))).toEqual([]);
    expect(textOf(out, "_inc/site-head.html")).toBe(SITE_HEAD_TAGS.join("\n"));
    for (const [path, n] of [
      ["index.html", 0],
      ["p3/index.html", 3]
    ] as const) {
      const source = textOf(out, path);
      expect(source.match(/<!--#include virtual="\/_inc\/site-head\.html" -->/g)).toHaveLength(1);
      expect(source).toContain(`<title>Page ${n}</title>`);
      expect(source).toContain(`<meta name="description" content="Page ${n} summary">`);
      expect(source).toContain(`<link rel="canonical" href="${SOURCE}/p${n}/">`);
      expect(source).toContain("<!-- <script src=");
      for (const tag of SITE_HEAD_TAGS) expect(source).not.toContain(tag);
    }
  });

  it("fills a page's missing description by reading through the head include", () => {
    const source = textOf(out, "p5/index.html");
    expect(source).toContain(`<meta name="description" content="${paragraph(5)}">`);
    expect(source).toContain('<meta property="og:title" content="Page 5">');
    expect(source.match(/og:type/g) ?? []).toHaveLength(0);
    expect(textOf(out, "_inc/site-head.html").match(/og:type/g)).toHaveLength(1);
  });

  it("names body blocks from the landmark, id, or first heading, and numbers only the rest", () => {
    const names = out.pages
      .map((item) => item.path)
      .filter((path) => path.startsWith("_inc/"))
      .sort();
    expect(names).toEqual([
      "_inc/footer.html",
      "_inc/nav.html",
      "_inc/opening-hours.html",
      "_inc/seasonal-offer.html",
      "_inc/section-1.html",
      "_inc/site-head.html"
    ]);
  });

  it("does not move the share tags when SEO is off, or when a person set another value", () => {
    const off = run(SITE, { version: 1, plugins: { seo: { enabled: false, source: "manual" } } });
    expect(textOf(off, "index.html")).not.toContain("og:site_name");
    expect(textOf(off, "_inc/site-head.html")).toContain("og:site_name");
    const other = run(SITE, {
      version: 1,
      plugins: { seo: { enabled: true, source: "manual", settings: { siteName: "Mine" } } }
    });
    const settings = seoSettingsFrom(textOf(other, PLUGINS_PATH));
    expect(settings?.siteName).toBe("Mine");
    expect(settings?.twitterSite).toBe("@acmeharbor");
    expect(textOf(other, "_inc/site-head.html")).toContain("og:site_name");
  });

  it("keeps a shared tag in the pages when another page has its own value for it", () => {
    const post = (type: string, n: number) =>
      `<html><head>\n<meta charset="utf-8">\n<title>P${n}</title>\n<meta property="og:type" content="${type}">\n</head><body><h1>P${n}</h1></body></html>`;
    const out = run({
      "a.html": post("website", 1),
      "b.html": post("website", 2),
      "c.html": post("website", 3),
      "post.html": post("article", 4)
    });
    expect(textOf(out, "_inc/site-head.html")).toBe('<meta charset="utf-8">');
    expect(textOf(out, "a.html")).toContain('<meta property="og:type" content="website">');
    expect(textOf(out, "post.html").match(/og:type/g)).toHaveLength(1);
  });

  it("does not move a shared script ahead of a page's own script that ran before it", () => {
    const own = (n: number) =>
      `<html><head>\n<meta charset="utf-8">\n<link rel="stylesheet" href="/a.css">\n<title>P${n}</title>\n<script>var pageData={id:${n}};</script>\n<script src="/js/reads-page-data.js"></script>\n</head><body><h1>P${n}</h1></body></html>`;
    const out = run({ "a.html": own(1), "b.html": own(2), "c.html": own(3) });
    expect(textOf(out, "_inc/site-head.html")).toBe(
      '<meta charset="utf-8">\n<link rel="stylesheet" href="/a.css">'
    );
    const source = textOf(out, "a.html");
    expect(source.indexOf("pageData")).toBeLessThan(source.indexOf("reads-page-data.js"));
  });

  it("re-imports to the same tags and include, and keeps a tag a person changed", () => {
    const again = run(SITE, plugins);
    expect(textOf(again, PLUGINS_PATH)).toBe(textOf(out, PLUGINS_PATH));
    expect(textOf(again, "_inc/site-head.html")).toBe(textOf(out, "_inc/site-head.html"));
    const edited = structuredClone(plugins);
    const tags = edited.plugins.tags!;
    const custom = (tags.settings as { customTags: Array<Record<string, unknown>> }).customTags;
    custom[0] = { ...custom[0], consent: "functional" };
    tags.source = "manual";
    const kept = parsePluginsFile(textOf(run(SITE, edited), PLUGINS_PATH)).plugins.tags;
    const after = (kept?.settings as { customTags: Array<Record<string, unknown>> }).customTags;
    expect(after).toEqual(custom);
  });

  it("leaves a small site, or a site with no repeated tags, alone", () => {
    const one = run({ "index.html": page(0) });
    expect(one.pages.some((item) => item.path.startsWith("_inc/"))).toBe(false);
    expect(textOf(one, "index.html")).toContain("og:site_name");
  });
});
