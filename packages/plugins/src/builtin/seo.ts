import { z } from "zod";

import {
  decodeEntities,
  escapeHtml,
  extractPageFacts,
  isHtmlPath,
  publicUrl,
  readAttributes
} from "../facts";
import { registerPlugin } from "../registry";
import type { Claim, EdgeRule, GeneratedFile, PageFacts, SiteIndex } from "../types";

export const SEO_PLUGIN_ID = "seo";

const SCHEMA_TYPES = ["Article", "NewsArticle", "BlogPosting", "Event", "Person"] as const;
type SchemaType = (typeof SCHEMA_TYPES)[number];

const MAX_URLS_PER_SITEMAP = 50_000;
const MAX_NEWS_URLS = 1_000;
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

const settingsSchema = z.object({
  origin: z
    .string()
    .default("")
    .refine((value) => value === "" || /^https?:\/\/[^\s/?#]+$/i.test(value), {
      message: "Use an address like https://www.example.com, with no path."
    })
    .describe(
      "The address of the live site, such as https://www.example.com. Sitemaps, canonical links, and structured data use it."
    ),
  productionHosts: z
    .array(z.string())
    .default([])
    .refine((hosts) => hosts.every((host) => HOST.test(host)), {
      message: "Give each host on its own line, without https:// or a path."
    })
    .describe(
      "Hosts that search engines may index. The host of the live address is always one. Every other host sends noindex, so preview and staging hosts stay out of search. Until this or the live address is set, every host sends noindex."
    ),
  noindexOtherHosts: z
    .boolean()
    .default(true)
    .describe("Send X-Robots-Tag: noindex from every host that is not a production host."),
  canonical: z
    .boolean()
    .default(true)
    .describe("Add a canonical link to pages that do not have one. Needs the live address."),
  structuredData: z
    .boolean()
    .default(true)
    .describe("Add structured data (JSON-LD) to pages that do not have it for their type."),
  breadcrumbs: z
    .boolean()
    .default(true)
    .describe("Add a BreadcrumbList built from the page's address."),
  siteName: z
    .string()
    .default("")
    .describe("Names the publisher in Article data and the publication in the news sitemap."),
  schemas: z
    .array(
      z.object({
        match: z
          .string()
          .regex(/^\/\S*$/, "Start the address pattern with a slash.")
          .refine((value) => value.split("*").length <= 4, "Use at most three * in a pattern."),
        type: z.enum(SCHEMA_TYPES)
      })
    )
    .default([])
    .describe(
      'Which structured data a page gets, by address, such as { "match": "/events/*", "type": "Event" }. Without a match, an article page (og:type article) is an Article and a profile page is a Person.'
    ),
  groupBy: z
    .enum(["path", "section"])
    .default("path")
    .describe("Split sitemaps by the first part of the address, or by the page's section."),
  news: z
    .boolean()
    .default(true)
    .describe("Build a news sitemap of NewsArticle pages published in the last few days."),
  newsMaxAgeDays: z.number().int().min(1).max(30).default(2),
  disallow: z
    .array(z.string())
    .default([])
    .refine((paths) => paths.every((path) => /^\/\S*$/.test(path)), {
      message: "Start each path with a slash."
    })
    .describe("Paths robots.txt asks crawlers to skip. Leave empty to allow everything.")
});

type Settings = z.output<typeof settingsSchema>;

export type SeoFacts = {
  noindex: boolean;
  canonical: string;
  types: string[];
  kind: SchemaType | "";
  lang: string;
  modified: string;
};

const ERROR_PAGES = new Set(["404.html", "410.html", "404/index.html", "410/index.html"]);

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function productionHosts(settings: Settings): string[] {
  const own = hostOf(settings.origin);
  return [
    ...new Set([...(own ? [own] : []), ...settings.productionHosts.map((h) => h.toLowerCase())])
  ];
}

function absolute(origin: string, url: string): string {
  if (!origin || url === "") return url;
  try {
    return new URL(url, origin).href;
  } catch {
    return url;
  }
}

function metaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const tag of html.matchAll(/<meta\b([^>]*?)\/?>/gi)) {
    const attrs = readAttributes(tag[1] ?? "");
    const key = (attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase();
    const content = (attrs.get("content") ?? "").trim();
    if (key && content && !map.has(key)) map.set(key, content);
  }
  return map;
}

function canonicalOf(html: string): string {
  for (const tag of html.matchAll(/<link\b([^>]*?)\/?>/gi)) {
    const attrs = readAttributes(tag[1] ?? "");
    const rel = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("canonical")) return (attrs.get("href") ?? "").trim();
  }
  return "";
}

function collectTypes(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectTypes(item, into);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  const type = record["@type"];
  for (const name of Array.isArray(type) ? type : [type]) {
    if (typeof name === "string") into.add(name.slice(name.lastIndexOf("/") + 1));
  }
  collectTypes(record["@graph"], into);
  collectTypes(record.mainEntity, into);
}

function jsonLdTypes(html: string): string[] {
  const found = new Set<string>();
  for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = readAttributes(script[1] ?? "");
    if ((attrs.get("type") ?? "").toLowerCase() !== "application/ld+json") continue;
    try {
      collectTypes(JSON.parse((script[2] ?? "").trim()), found);
    } catch {
      continue;
    }
  }
  return [...found];
}

function globMatches(pattern: string, url: string): boolean {
  const body = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[\\s\\S]*");
  return new RegExp(`^${body}$`).test(url);
}

function kindFor(settings: Settings, url: string, meta: Map<string, string>): SeoFacts["kind"] {
  for (const entry of settings.schemas) if (globMatches(entry.match, url)) return entry.type;
  const type = (meta.get("og:type") ?? "").toLowerCase();
  if (type === "article") return "Article";
  if (type === "profile") return "Person";
  if (meta.has("event:start_time")) return "Event";
  return "";
}

function readFacts(path: string, html: string, settings: Settings): SeoFacts {
  const meta = metaMap(html);
  const robots = (meta.get("robots") ?? "").toLowerCase();
  const lang = /<html\b[^>]*?\blang\s*=\s*["']?([A-Za-z]{2,3})/i.exec(html)?.[1] ?? "";
  return {
    noindex: /\bnoindex\b|\bnone\b/.test(robots),
    canonical: canonicalOf(html),
    types: jsonLdTypes(html),
    kind: kindFor(settings, publicUrl(path), meta),
    lang: lang.toLowerCase(),
    modified: meta.get("article:modified_time") ?? meta.get("og:updated_time") ?? ""
  };
}

function isError(path: string): boolean {
  return ERROR_PAGES.has(path);
}

function samePage(canonical: string, own: string, origin: string): boolean {
  if (canonical === "") return true;
  try {
    const a = new URL(canonical, origin || "https://flagstage.invalid");
    const b = new URL(own, origin || "https://flagstage.invalid");
    const trim = (value: string) => value.replace(/\/+$/, "") || "/";
    return (!origin || a.origin === b.origin) && trim(a.pathname) === trim(b.pathname);
  } catch {
    return false;
  }
}

function listed(page: PageFacts, settings: Settings): boolean {
  if (!isHtmlPath(page.path) || isError(page.path)) return false;
  const seo = page.fields.seo as SeoFacts | undefined;
  if (seo?.noindex) return false;
  return samePage(seo?.canonical ?? "", page.url, settings.origin);
}

function xml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function slug(value: string): string {
  const text = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return text || "pages";
}

function groupOf(page: PageFacts, settings: Settings): string {
  if (settings.groupBy === "section") return slug(page.section);
  const first = page.url.split("/").filter(Boolean)[0];
  return !first || first.includes(".") ? "pages" : slug(first);
}

function validDate(value: string): string {
  return value !== "" && !Number.isNaN(Date.parse(value)) ? value : "";
}

function urlset(entries: string[], news = false): string {
  const ns = news ? ' xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"' : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${ns}>\n${entries.join("\n")}\n</urlset>\n`;
}

function sitemapFiles(index: SiteIndex, settings: Settings, now: number): GeneratedFile[] {
  const pages = index.pages.filter((page) => listed(page, settings));
  const groups = new Map<string, PageFacts[]>();
  for (const page of pages) {
    const id = groupOf(page, settings);
    const members = groups.get(id);
    if (members) members.push(page);
    else groups.set(id, [page]);
  }
  const children: Array<{ path: string; lastmod: string }> = [];
  const files: GeneratedFile[] = [];
  const file = (path: string, body: string): GeneratedFile => ({
    path,
    body,
    contentType: "application/xml; charset=utf-8",
    replaces: true
  });
  for (const [id, members] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (let at = 0, part = 1; at < members.length; at += MAX_URLS_PER_SITEMAP, part += 1) {
      const chunk = members.slice(at, at + MAX_URLS_PER_SITEMAP);
      const entries = chunk.map((page) => {
        const seo = page.fields.seo as SeoFacts | undefined;
        const lastmod = validDate(seo?.modified || page.date);
        return `<url><loc>${xml(absolute(settings.origin, page.url))}</loc>${lastmod ? `<lastmod>${xml(lastmod)}</lastmod>` : ""}</url>`;
      });
      const path = `sitemap-${id}${part === 1 ? "" : `-${part}`}.xml`;
      const newest = chunk
        .map((page) => validDate((page.fields.seo as SeoFacts | undefined)?.modified || page.date))
        .sort()
        .at(-1);
      children.push({ path, lastmod: newest ?? "" });
      files.push(file(path, urlset(entries)));
    }
  }
  if (settings.news) {
    const cutoff = now - settings.newsMaxAgeDays * 86_400_000;
    const fresh = pages
      .filter((page) => {
        const seo = page.fields.seo as SeoFacts | undefined;
        const stamp = Date.parse(page.date);
        return (
          (seo?.kind === "NewsArticle" || seo?.types.includes("NewsArticle")) &&
          !Number.isNaN(stamp) &&
          stamp >= cutoff &&
          stamp <= now + 86_400_000
        );
      })
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, MAX_NEWS_URLS);
    if (fresh.length > 0) {
      const name = settings.siteName || hostOf(settings.origin);
      const entries = fresh.map((page) => {
        const seo = page.fields.seo as SeoFacts | undefined;
        return `<url><loc>${xml(absolute(settings.origin, page.url))}</loc><news:news><news:publication><news:name>${xml(name)}</news:name><news:language>${xml(seo?.lang || "en")}</news:language></news:publication><news:publication_date>${xml(page.date)}</news:publication_date><news:title>${xml(page.title)}</news:title></news:news></url>`;
      });
      files.push(file("news-sitemap.xml", urlset(entries, true)));
      children.push({ path: "news-sitemap.xml", lastmod: "" });
    }
  }
  if (children.length === 0) {
    return [file("sitemap.xml", urlset([]))];
  }
  const items = children.map(
    (child) =>
      `<sitemap><loc>${xml(absolute(settings.origin, `/${child.path}`))}</loc>${child.lastmod ? `<lastmod>${xml(child.lastmod)}</lastmod>` : ""}</sitemap>`
  );
  return [
    file(
      "sitemap.xml",
      `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join("\n")}\n</sitemapindex>\n`
    ),
    ...files
  ];
}

function robotsFile(settings: Settings): GeneratedFile {
  const lines = ["User-agent: *"];
  if (settings.disallow.length === 0) lines.push("Disallow:");
  for (const path of settings.disallow) lines.push(`Disallow: ${path}`);
  if (settings.origin) lines.push("", `Sitemap: ${absolute(settings.origin, "/sitemap.xml")}`);
  return {
    path: "robots.txt",
    body: `${lines.join("\n")}\n`,
    contentType: "text/plain; charset=utf-8"
  };
}

function textOf(html: string, pattern: RegExp): string {
  return decodeEntities((pattern.exec(html)?.[1] ?? "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function words(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    text = segment;
  }
  return text
    .replace(/\.html?$/i, "")
    .replace(/[-_+]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function drop<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== "" && item !== undefined)
  ) as T;
}

function articleData(
  kind: "Article" | "NewsArticle" | "BlogPosting",
  facts: PageFacts,
  html: string,
  meta: Map<string, string>,
  settings: Settings,
  url: string
): Record<string, unknown> {
  const author = meta.get("article:author") ?? meta.get("author") ?? "";
  const modified = validDate(meta.get("article:modified_time") ?? "");
  const image = facts.image ? absolute(settings.origin, facts.image) : "";
  return drop({
    "@context": "https://schema.org",
    "@type": kind,
    headline: (facts.title || textOf(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i)).slice(0, 110),
    description: facts.description,
    image: image ? [image] : "",
    datePublished: validDate(facts.date),
    dateModified: modified,
    author: author && !/^https?:/i.test(author) ? { "@type": "Person", name: author } : "",
    publisher: settings.siteName ? { "@type": "Organization", name: settings.siteName } : "",
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    articleSection: facts.section,
    keywords: facts.tags.join(", ")
  });
}

function eventData(
  facts: PageFacts,
  html: string,
  meta: Map<string, string>,
  settings: Settings,
  url: string
): Record<string, unknown> | null {
  const start = validDate(
    meta.get("event:start_time") ??
      /<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] ??
      ""
  );
  const name = textOf(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || facts.title;
  if (!start || !name) return null;
  const place = meta.get("event:location") ?? "";
  const image = facts.image ? absolute(settings.origin, facts.image) : "";
  return drop({
    "@context": "https://schema.org",
    "@type": "Event",
    name,
    startDate: start,
    endDate: validDate(meta.get("event:end_time") ?? ""),
    description: facts.description,
    image: image ? [image] : "",
    url,
    location: place ? { "@type": "Place", name: place } : ""
  });
}

function personData(
  facts: PageFacts,
  html: string,
  meta: Map<string, string>,
  settings: Settings,
  url: string
): Record<string, unknown> | null {
  const named = [meta.get("profile:first_name"), meta.get("profile:last_name")]
    .filter(Boolean)
    .join(" ");
  const name = named || textOf(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || facts.title;
  if (!name) return null;
  return drop({
    "@context": "https://schema.org",
    "@type": "Person",
    name,
    description: facts.description,
    image: facts.image ? absolute(settings.origin, facts.image) : "",
    url
  });
}

function breadcrumbData(
  facts: PageFacts,
  settings: Settings,
  url: string
): Record<string, unknown> | null {
  const segments = facts.url
    .split("/")
    .filter(Boolean)
    .filter((part, at, all) => !(at === all.length - 1 && /^index\.html?$/i.test(part)));
  if (segments.length === 0) return null;
  const items: Array<Record<string, unknown>> = [
    { "@type": "ListItem", position: 1, name: "Home", item: absolute(settings.origin, "/") }
  ];
  segments.forEach((segment, at) => {
    const last = at === segments.length - 1;
    const path = `/${segments.slice(0, at + 1).join("/")}/`;
    items.push(
      drop({
        "@type": "ListItem",
        position: at + 2,
        name: last && facts.title ? facts.title : words(segment),
        item: last ? url : absolute(settings.origin, path)
      })
    );
  });
  return { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items };
}

function scriptTag(data: Record<string, unknown>): string {
  const json = JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  return `<script type="application/ld+json">${json}</script>`;
}

function enhance(html: string, path: string, settings: Settings): string {
  if (!isHtmlPath(path) || isError(path) || !/<\/head\s*>/i.test(html)) return html;
  const url = publicUrl(path);
  const seo = readFacts(path, html, settings);
  const parts: string[] = [];
  const self = absolute(settings.origin, url);
  if (settings.canonical && settings.origin && seo.canonical === "" && !seo.noindex) {
    parts.push(`<link rel="canonical" href="${escapeHtml(self)}">`);
  }
  if (settings.structuredData && !seo.noindex) {
    const facts = extractPageFacts(path, html);
    const meta = metaMap(html);
    const has = new Set(seo.types);
    const blocks: Array<Record<string, unknown> | null> = [];
    if (seo.kind === "Event" && !has.has("Event")) {
      blocks.push(eventData(facts, html, meta, settings, self));
    } else if (seo.kind === "Person" && !has.has("Person")) {
      blocks.push(personData(facts, html, meta, settings, self));
    } else if (
      (seo.kind === "Article" || seo.kind === "NewsArticle" || seo.kind === "BlogPosting") &&
      !["Article", "NewsArticle", "BlogPosting"].some((type) => has.has(type)) &&
      facts.title
    ) {
      blocks.push(articleData(seo.kind, facts, html, meta, settings, self));
    }
    if (settings.breadcrumbs && !has.has("BreadcrumbList")) {
      blocks.push(breadcrumbData(facts, settings, self));
    }
    for (const block of blocks) if (block) parts.push(scriptTag(block));
  }
  if (parts.length === 0) return html;
  return html.replace(/<\/head\s*>/i, (close) => `${parts.join("\n")}\n${close}`);
}

function discoverOrigin(
  page: { path: string; html: string; url?: string },
  sourceUrl?: string
): Array<{ confidence: number; config: Record<string, unknown>; evidence: string; label: string }> {
  const claims = [];
  const depth = page.path
    .replace(/(?:^|\/)index\.html?$/i, "")
    .split("/")
    .filter(Boolean).length;
  if (depth > 1) return [];
  const canonical = canonicalOf(page.html);
  if (/^https?:\/\//i.test(canonical)) {
    try {
      const origin = new URL(canonical).origin;
      claims.push({
        confidence: 0.8,
        config: { origin },
        evidence: `${page.path} names ${origin} as its canonical address.`,
        label: "canonical"
      });
    } catch {
      // A canonical link that does not parse says nothing about the origin.
    }
  }
  if (page.path === "index.html" && sourceUrl) {
    try {
      const origin = new URL(sourceUrl).origin;
      claims.push({
        confidence: 0.6,
        config: { origin },
        evidence: `The site was imported from ${origin}.`,
        label: "source address"
      });
    } catch {
      // No usable source address.
    }
  }
  return claims;
}

/**
 * The home page's canonical origin, else the one most canonical links name,
 * else the address the site was imported from. One page that names another
 * site as canonical, such as a syndicated story, does not decide it.
 */
function chooseOrigin(claims: Claim[]): string | undefined {
  const origins = (list: Claim[]) =>
    list
      .map((claim) => claim.config?.origin)
      .filter((value): value is string => typeof value === "string");
  const canonical = claims.filter((claim) => claim.label === "canonical");
  const home = origins(canonical.filter((claim) => claim.page === "index.html"))[0];
  if (home) return home;
  const votes = new Map<string, number>();
  for (const origin of origins(canonical)) votes.set(origin, (votes.get(origin) ?? 0) + 1);
  let best: string | undefined;
  for (const [origin, count] of votes) if (count > (votes.get(best ?? "") ?? 0)) best = origin;
  return best ?? origins(claims)[0];
}

export const seoPlugin = registerPlugin({
  id: SEO_PLUGIN_ID,
  label: "SEO",
  description:
    "Sitemaps per collection and a news sitemap, robots.txt, canonical links, structured data, and noindex on every host that is not the live site.",
  version: "1",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Set the live address of the site. Search engines may index only that host. Every other host sends noindex."
    },
    index: ({ path, html }, { settings }) =>
      isHtmlPath(path) ? readFacts(path, html, settings as Settings) : null,
    transform: (html, page, { settings }) => enhance(html, page.path, settings as Settings),
    generate: ({ settings, index, readFile }) => {
      const value = settings as Settings;
      const files: GeneratedFile[] = [];
      if (readFile("robots.txt") === null) files.push(robotsFile(value));
      if (value.origin) files.push(...sitemapFiles(index, value, Date.now()));
      return files;
    },
    edge: ({ settings }): EdgeRule[] => {
      const value = settings as Settings;
      if (!value.noindexOtherHosts) return [];
      return [
        {
          kind: "response-header",
          name: "X-Robots-Tag",
          value: "noindex, nofollow",
          unlessHosts: productionHosts(value)
        }
      ];
    },
    discover: (page, ctx) => discoverOrigin(page, ctx.sourceUrl),
    importHints(claims: Claim[], ctx) {
      const origin = chooseOrigin(claims);
      if (!origin) return null;
      const host = hostOf(origin);
      return {
        enabled: true,
        settings: {
          ...ctx.existing,
          origin,
          productionHosts: host ? [host] : []
        }
      };
    },
    skills: () => [
      {
        slug: "seo",
        name: "SEO",
        description: "How sitemaps, canonical links, and structured data are handled on this site.",
        body: [
          "# SEO",
          "",
          "- The SEO plugin builds sitemap.xml, robots.txt, canonical links, and structured data when the site is published. Do not write them into pages by hand.",
          '- To keep a page out of search, add `<meta name="robots" content="noindex">`. The sitemap leaves it out.',
          "- Dates, titles, descriptions, and images in a page's head feed the sitemap and the structured data. Keep them correct."
        ].join("\n")
      }
    ]
  }
});
