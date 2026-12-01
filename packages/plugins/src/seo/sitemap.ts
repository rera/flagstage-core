import { isHtmlPath } from "../facts";
import type { GeneratedFile, PageFacts, SiteIndex } from "../types";
import type { SeoFacts } from "./facts";
import { absolute, hostOf, isErrorPage, validDate } from "./html";
import type { SeoSettings } from "./settings";

/** The sitemap protocol's limit on URLs in one file. */
export const MAX_URLS_PER_SITEMAP = 50_000;
/** The protocol allows 50 MB uncompressed. A file is closed well before it. */
export const MAX_SITEMAP_BYTES = 45_000_000;
const MAX_NEWS_URLS = 1_000;

function seoOf(page: PageFacts): SeoFacts | undefined {
  return page.fields.seo as SeoFacts | undefined;
}

function samePage(canonical: string, own: string, origin: string): boolean {
  if (canonical === "") return true;
  try {
    const a = new URL(canonical, origin || "https://flagstage.invalid");
    const b = new URL(own, origin || "https://flagstage.invalid");
    const trim = (value: string) => value.replace(/\/+$/, "") || "/";
    // Only the host says whose page it is. A canonical that says http for an https site is still this page, but a scheme that is not a web address is not.
    return (
      /^https?:$/.test(a.protocol) &&
      (!origin || a.host === b.host) &&
      trim(a.pathname) === trim(b.pathname)
    );
  } catch {
    return false;
  }
}

/** A page belongs in the sitemap unless it is an error page, says noindex, or names another page as canonical. */
export function listed(page: PageFacts, settings: SeoSettings): boolean {
  if (!isHtmlPath(page.path) || isErrorPage(page.path)) return false;
  const seo = seoOf(page);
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

function groupOf(page: PageFacts, by: "path" | "section"): string {
  if (by === "section") return slug(page.section);
  const first = page.url.split("/").filter(Boolean)[0];
  return !first || first.includes(".") ? "pages" : slug(first);
}

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';

function urlset(entries: readonly string[], news = false): string {
  const ns = news ? ' xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"' : "";
  return `${HEAD}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${ns}>\n${entries.join("\n")}\n</urlset>\n`;
}

function lastModified(page: PageFacts): string {
  return validDate(seoOf(page)?.modified || page.date);
}

/** Cut a run of entries into files that stay under both limits. */
function chunks(entries: readonly string[], maxUrls: number, maxBytes: number): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = Buffer.byteLength(entry) + 1;
    if (current.length > 0 && (current.length >= maxUrls || bytes + size > maxBytes)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length > 0) out.push(current);
  return out;
}

export type SitemapLimits = { urls: number; bytes: number };

const LIMITS: SitemapLimits = { urls: MAX_URLS_PER_SITEMAP, bytes: MAX_SITEMAP_BYTES };

export type SitemapFiles = {
  files: GeneratedFile[];
  /** Sitemaps for robots.txt to name besides `sitemap.xml`, such as the news sitemap of a single-file site. */
  extra: string[];
};

/**
 * `sitemap.xml` for the site, and the files under it. One file lists every
 * page until there are more than the protocol allows in a file. Then
 * `sitemap.xml` is an index of files, one per first part of the address (or
 * section) and part. Memory follows the pages' own index records and one
 * file's entries at a time.
 */
export function sitemapFiles(
  index: SiteIndex,
  settings: SeoSettings,
  now: number,
  limits: SitemapLimits = LIMITS
): SitemapFiles {
  const pages = index.pages.filter((page) => listed(page, settings));
  const file = (path: string, body: string): GeneratedFile => ({
    path,
    body,
    contentType: "application/xml; charset=utf-8",
    replaces: true
  });
  const entryOf = (page: PageFacts) => {
    const lastmod = lastModified(page);
    return `<url><loc>${xml(absolute(settings.origin, page.url))}</loc>${lastmod ? `<lastmod>${xml(lastmod)}</lastmod>` : ""}</url>`;
  };
  const news = settings.news ? newsFile(pages, settings, now) : null;

  const single = settings.groupBy === "auto" && pages.length <= limits.urls;
  const entries = single ? pages.map(entryOf) : [];
  if (single && chunks(entries, limits.urls, limits.bytes).length <= 1) {
    return {
      files: [file("sitemap.xml", urlset(entries)), ...(news ? [news] : [])],
      extra: news ? [news.path] : []
    };
  }

  const by = settings.groupBy === "section" ? "section" : "path";
  const groups = new Map<string, PageFacts[]>();
  for (const page of pages) {
    const id = groupOf(page, by);
    const members = groups.get(id);
    if (members) members.push(page);
    else groups.set(id, [page]);
  }
  const children: Array<{ path: string; lastmod: string }> = [];
  const files: GeneratedFile[] = [];
  for (const [id, members] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const parts = chunks(members.map(entryOf), limits.urls, limits.bytes);
    let at = 0;
    parts.forEach((part, number) => {
      const path = `sitemap-${id}${number === 0 ? "" : `-${number + 1}`}.xml`;
      const chunk = members.slice(at, at + part.length);
      at += part.length;
      const newest = chunk.map(lastModified).sort().at(-1);
      children.push({ path, lastmod: newest ?? "" });
      files.push(file(path, urlset(part)));
    });
  }
  if (news) {
    files.push(news);
    children.push({ path: news.path, lastmod: "" });
  }
  if (children.length === 0) return { files: [file("sitemap.xml", urlset([]))], extra: [] };
  const items = children.map(
    (child) =>
      `<sitemap><loc>${xml(absolute(settings.origin, `/${child.path}`))}</loc>${child.lastmod ? `<lastmod>${xml(child.lastmod)}</lastmod>` : ""}</sitemap>`
  );
  return {
    files: [
      file(
        "sitemap.xml",
        `${HEAD}<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join("\n")}\n</sitemapindex>\n`
      ),
      ...files
    ],
    extra: []
  };
}

function newsFile(
  pages: readonly PageFacts[],
  settings: SeoSettings,
  now: number
): GeneratedFile | null {
  const cutoff = now - settings.newsMaxAgeDays * 86_400_000;
  const fresh = pages
    .filter((page) => {
      const seo = seoOf(page);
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
  if (fresh.length === 0) return null;
  const name = settings.siteName || hostOf(settings.origin);
  const entries = fresh.map((page) => {
    const seo = seoOf(page);
    return `<url><loc>${xml(absolute(settings.origin, page.url))}</loc><news:news><news:publication><news:name>${xml(name)}</news:name><news:language>${xml(seo?.lang || "en")}</news:language></news:publication><news:publication_date>${xml(page.date)}</news:publication_date><news:title>${xml(page.title)}</news:title></news:news></url>`;
  });
  return {
    path: "news-sitemap.xml",
    body: urlset(entries, true),
    contentType: "application/xml; charset=utf-8",
    replaces: true
  };
}

/** The lines of `robots.txt`: the site's own, or the generated allow-all with its disallowed paths. */
export function robotsFile(settings: SeoSettings, extraSitemaps: readonly string[]): GeneratedFile {
  const sitemaps = settings.origin
    ? ["/sitemap.xml", ...extraSitemaps.map((path) => `/${path}`)].map(
        (path) => `Sitemap: ${absolute(settings.origin, path)}`
      )
    : [];
  let lines: string[];
  if (settings.robots.length > 0) {
    lines = [];
    for (const line of settings.robots) {
      if (/^user-agent\s*:/i.test(line) && lines.length > 0) lines.push("");
      lines.push(line);
    }
    const own = lines.some((line) => /^sitemap\s*:/i.test(line));
    if (sitemaps.length > 0 && !own) lines.push("", ...sitemaps);
  } else {
    lines = ["User-agent: *"];
    if (settings.disallow.length === 0) lines.push("Disallow:");
    for (const path of settings.disallow) lines.push(`Disallow: ${path}`);
    if (sitemaps.length > 0) lines.push("", ...sitemaps);
  }
  return {
    path: "robots.txt",
    body: `${lines.join("\n")}\n`,
    contentType: "text/plain; charset=utf-8"
  };
}
