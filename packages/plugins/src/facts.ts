import type { PageFacts } from "./types";

const ARTICLE_TYPES = new Set(["Article", "NewsArticle", "BlogPosting"]);

/** Public URL path of an output file. `news/index.html` is `/news/`. */
export function publicUrl(path: string): string {
  if (path === "index.html") return "/";
  if (path.endsWith("/index.html")) return `/${path.slice(0, -"index.html".length)}`;
  return `/${path}`;
}

/**
 * A copy of a string that does not point into the string it was cut from. A
 * long enough slice keeps all of its source in memory, so a fact read out of
 * a page and kept for the rest of a build keeps the whole page unless it is
 * copied. The copy goes through JSON, which keeps every UTF-16 unit.
 */
export function detached(value: string): string {
  return JSON.parse(JSON.stringify(value)) as string;
}

export function isHtmlPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

/**
 * The facts every plugin reads about a page. JSON-LD `Article`,
 * `NewsArticle`, and `BlogPosting` come first. Open Graph and `article:*`
 * meta tags fill what is missing. This is the one parser the plugin
 * framework uses. Plugins add their own facts through the `index` hook.
 */
export function extractPageFacts(path: string, html: string): PageFacts {
  const ld = jsonLdFacts(html);
  const meta = metaFacts(html);
  const title = ld?.headline || meta.ogTitle || titleTag(html);
  return {
    path,
    url: publicUrl(path),
    title: detached(title),
    description: detached(ld?.description || meta.description),
    date: detached(ld?.date || meta.date),
    section: detached(ld?.section || meta.section),
    tags: (ld && ld.tags.length > 0 ? ld.tags : meta.tags).map(detached),
    image: detached(ld?.image || meta.image),
    fields: {}
  };
}

type Ld = {
  headline: string;
  date: string;
  section: string;
  tags: string[];
  description: string;
  image: string;
};

function jsonLdFacts(html: string): Ld | null {
  for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = readAttributes(script[1] ?? "");
    if ((attrs.get("type") ?? "").toLowerCase() !== "application/ld+json") continue;
    const article = firstArticle(parseJson(script[2] ?? ""));
    if (!article) continue;
    return {
      headline: text(article.headline),
      date: text(article.datePublished),
      section: text(article.articleSection),
      tags: keywordList(article.keywords),
      description: text(article.description),
      image: imageValue(article.image)
    };
  }
  return null;
}

function parseJson(raw: string): unknown {
  let body = raw.trim().replace(/^\uFEFF/, "");
  if (body.startsWith("<!--")) return null;
  body = body
    .replace(/^<!\[CDATA\[/, "")
    .replace(/\]\]>$/, "")
    .trim();
  if (!body) return null;
  try {
    let parsed: unknown = JSON.parse(body);
    if (typeof parsed === "string") parsed = JSON.parse(parsed);
    return parsed;
  } catch {
    return null;
  }
}

function firstArticle(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstArticle(item);
      if (found) return found;
    }
    return null;
  }
  const record = asRecord(value);
  if (!record) return null;
  if (typeNames(record["@type"]).some(isArticleType)) return record;
  return firstArticle(record["@graph"]) ?? firstArticle(record.mainEntity);
}

function isArticleType(type: string): boolean {
  const name = type.includes("/") ? type.slice(type.lastIndexOf("/") + 1) : type;
  return ARTICLE_TYPES.has(name);
}

function typeNames(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function keywordList(value: unknown): string[] {
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => decodeEntities(item).trim())
      .filter((item) => item !== "");
  }
  if (!Array.isArray(value)) return [];
  const tags: string[] = [];
  for (const item of value) if (typeof item === "string") tags.push(...keywordList(item));
  return tags;
}

function imageValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = imageValue(item);
      if (found) return found;
    }
    return "";
  }
  const record = asRecord(value);
  return record ? text(record.url) : "";
}

type Meta = {
  ogTitle: string;
  description: string;
  date: string;
  section: string;
  tags: string[];
  image: string;
};

function metaFacts(html: string): Meta {
  const meta: Meta = { ogTitle: "", description: "", date: "", section: "", tags: [], image: "" };
  for (const tag of html.matchAll(/<meta\b([^>]*?)\/?>/gi)) {
    const attrs = readAttributes(tag[1] ?? "");
    const key = (attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase();
    const content = attrs.get("content") ?? "";
    if (!key || !content) continue;
    if (key === "og:title" && !meta.ogTitle) meta.ogTitle = content.trim();
    else if ((key === "description" || key === "og:description") && !meta.description) {
      meta.description = content.trim();
    } else if (key === "article:published_time" && !meta.date) meta.date = content.trim();
    else if (key === "article:section" && !meta.section) meta.section = content.trim();
    else if (key === "article:tag") meta.tags.push(content.trim());
    else if (key === "og:image" && !meta.image) meta.image = content.trim();
  }
  return meta;
}

function titleTag(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match
    ? decodeEntities(match[1] ?? "")
        .replace(/\s+/g, " ")
        .trim()
    : "";
}

export function readAttributes(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const pattern = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of raw.matchAll(pattern)) {
    const name = match[1]?.toLowerCase();
    if (!name || attrs.has(name)) continue;
    attrs.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
  }
  return attrs;
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_whole, hex: string) => safeChar(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_whole, dec: string) => safeChar(Number.parseInt(dec, 10)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function safeChar(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function text(value: unknown): string {
  return typeof value === "string" ? decodeEntities(value).trim() : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
