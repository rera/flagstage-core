import type { PageFacts } from "./types";

const ARTICLE_TYPES = new Set(["Article", "NewsArticle", "BlogPosting"]);

/** Public URL path of an output file. `news/index.html` is `/news/`. */
export function publicUrl(path: string): string {
  if (path === "index.html") return "/";
  if (path.endsWith("/index.html")) return `/${path.slice(0, -"index.html".length)}`;
  return `/${path}`;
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
  const tags = ld && ld.tags.length > 0 ? ld.tags : meta.tags;
  const categories = ld && ld.categories.length > 0 ? ld.categories : meta.categories;
  const taxonomy: Record<string, string[]> = {};
  const add = (name: string, terms: string[]) => {
    const unique = [...new Set(terms.map((term) => term.trim()).filter((term) => term !== ""))];
    if (unique.length > 0) taxonomy[name] = unique;
  };
  add("category", categories);
  add("series", [...(ld?.series ?? []), ...(meta.taxonomy.get("series") ?? [])]);
  add("tags", tags);
  for (const [name, terms] of meta.taxonomy) if (name !== "series") add(name, terms);
  const image = { ...(ld?.image.url ? ld.image : meta.image) };
  if (ld?.image.url && (meta.image.url === "" || meta.image.url === ld.image.url)) {
    image.alt ||= meta.image.alt;
    image.width ||= meta.image.width;
    image.height ||= meta.image.height;
  }
  return {
    id: meta.id || ld?.identifier || path,
    type: meta.type || (ld ? "article" : ogType(meta.ogType)),
    path,
    url: publicUrl(path),
    title,
    description: ld?.description || meta.description,
    date: ld?.date || meta.date,
    author: ld?.author || meta.author,
    section: ld?.section || meta.section || categories[0] || "",
    tags,
    taxonomy,
    refs: [...new Set([...(ld?.refs ?? []), ...meta.refs])],
    image: safeUrl(image.url),
    imageAlt: image.alt,
    imageWidth: image.width,
    imageHeight: image.height,
    fields: {}
  };
}

function ogType(value: string): string {
  const type = value.trim().toLowerCase();
  return type === "" || type === "website" ? "page" : type;
}

type ImageFacts = { url: string; alt: string; width: number; height: number };

type Ld = {
  headline: string;
  date: string;
  section: string;
  categories: string[];
  tags: string[];
  description: string;
  image: ImageFacts;
  author: string;
  series: string[];
  identifier: string;
  refs: string[];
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
      section: sectionList(article.articleSection)[0] ?? "",
      categories: sectionList(article.articleSection),
      tags: keywordList(article.keywords),
      description: text(article.description),
      image: imageFacts(article.image),
      author: authorNames(article.author),
      series: seriesNames(article.isPartOf),
      identifier: identifierValue(article.identifier),
      refs: urlList(article.relatedLink)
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

function imageFacts(value: unknown): ImageFacts {
  if (typeof value === "string") return { url: value.trim(), alt: "", width: 0, height: 0 };
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = imageFacts(item);
      if (found.url) return found;
    }
    return { url: "", alt: "", width: 0, height: 0 };
  }
  const record = asRecord(value);
  if (!record) return { url: "", alt: "", width: 0, height: 0 };
  return {
    url: text(record.url) || text(record.contentUrl),
    alt: text(record.caption) || text(record.description) || text(record.name),
    width: size(record.width),
    height: size(record.height)
  };
}

function size(value: unknown): number {
  const number = typeof value === "number" ? value : Number.parseInt(text(value), 10);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function safeUrl(value: string): string {
  const url = value.trim();
  if (
    url === "" ||
    [...url].some((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f;
    })
  ) {
    return "";
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  return scheme === undefined || scheme === "http" || scheme === "https" ? url : "";
}

function sectionList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.map(text).filter((item) => item !== "");
}

function authorNames(value: unknown): string {
  const items = Array.isArray(value) ? value : [value];
  const names: string[] = [];
  for (const item of items) {
    const name = typeof item === "string" ? text(item) : text(asRecord(item)?.name);
    if (name) names.push(name);
  }
  return names.join(", ");
}

function seriesNames(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  const names: string[] = [];
  for (const item of items) {
    const record = asRecord(item);
    if (!record || !typeNames(record["@type"]).some((type) => /Series|Periodical/.test(type))) {
      continue;
    }
    const name = text(record.name);
    if (name) names.push(name);
  }
  return names;
}

function identifierValue(value: unknown): string {
  if (typeof value === "number") return String(value);
  return text(value);
}

function urlList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.map(text).filter((item) => item !== "");
}

type Meta = {
  ogTitle: string;
  ogType: string;
  description: string;
  date: string;
  section: string;
  categories: string[];
  tags: string[];
  image: ImageFacts;
  author: string;
  id: string;
  type: string;
  taxonomy: Map<string, string[]>;
  refs: string[];
};

function metaFacts(html: string): Meta {
  const meta: Meta = {
    ogTitle: "",
    ogType: "",
    description: "",
    date: "",
    section: "",
    categories: [],
    tags: [],
    image: { url: "", alt: "", width: 0, height: 0 },
    author: "",
    id: "",
    type: "",
    taxonomy: new Map(),
    refs: []
  };
  for (const tag of html.matchAll(/<meta\b([^>]*?)\/?>/gi)) {
    const attrs = readAttributes(tag[1] ?? "");
    const key = (attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase();
    const content = attrs.get("content") ?? "";
    if (!key || !content) continue;
    if (key === "og:title" && !meta.ogTitle) meta.ogTitle = content.trim();
    else if ((key === "description" || key === "og:description") && !meta.description) {
      meta.description = content.trim();
    } else if (key === "article:published_time" && !meta.date) meta.date = content.trim();
    else if (key === "article:section") {
      if (!meta.section) meta.section = content.trim();
      meta.categories.push(content.trim());
    } else if (key === "article:tag") meta.tags.push(content.trim());
    else if (key === "og:image" && !meta.image.url) meta.image.url = content.trim();
    else if (key === "og:image:alt" && !meta.image.alt) meta.image.alt = content.trim();
    else if (key === "og:image:width" && !meta.image.width) meta.image.width = size(content);
    else if (key === "og:image:height" && !meta.image.height) meta.image.height = size(content);
    else if (key === "og:type" && !meta.ogType) meta.ogType = content.trim();
    else if ((key === "author" || key === "article:author") && !meta.author) {
      if (!/^https?:\/\//i.test(content.trim())) meta.author = content.trim();
    } else if (key === "flagstage:id" && !meta.id) meta.id = content.trim();
    else if (key === "flagstage:type" && !meta.type) meta.type = content.trim().toLowerCase();
    else if (key === "flagstage:ref") meta.refs.push(content.trim());
    else if (key.startsWith("flagstage:taxonomy:")) {
      const name = key.slice("flagstage:taxonomy:".length);
      if (/^[a-z][a-z0-9-]*$/.test(name))
        meta.taxonomy.set(name, [...(meta.taxonomy.get(name) ?? []), content.trim()]);
    }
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
