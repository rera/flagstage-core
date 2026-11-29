import { decodeEntities, readAttributes } from "../facts";

/** Every `<name>` tag, with its attributes in group 1. A quoted value may hold a `>`. */
export function tagPattern(name: "meta" | "link"): RegExp {
  return new RegExp(`<${name}\\b((?:"[^"]*"|'[^']*'|[^'">])*?)\\/?>`, "gi");
}

/** A `<meta>` tag's lowercase `property` or `name`, and its trimmed content, from its attributes. */
export function metaEntry(raw: string): { key: string; content: string } {
  const attrs = readAttributes(raw);
  return {
    key: (attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase(),
    content: (attrs.get("content") ?? "").trim()
  };
}

/** Every `<meta>` in the page by lowercase `property` or `name`. The first one wins and empty ones are ignored. */
export function metaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const tag of html.matchAll(tagPattern("meta"))) {
    const { key, content } = metaEntry(tag[1] ?? "");
    if (key && content && !map.has(key)) map.set(key, content);
  }
  return map;
}

export function canonicalOf(html: string): string {
  for (const tag of html.matchAll(tagPattern("link"))) {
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

/** The schema.org types the page's JSON-LD already declares. */
export function jsonLdTypes(html: string): string[] {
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

/** The text of the first match, with tags removed, entities decoded, and whitespace collapsed. */
export function textOf(html: string, pattern: RegExp): string {
  return plainText(pattern.exec(html)?.[1] ?? "");
}

export function plainText(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function validDate(value: string): string {
  return value !== "" && !Number.isNaN(Date.parse(value)) ? value : "";
}

export function absolute(origin: string, url: string): string {
  if (!origin || url === "") return url;
  try {
    return new URL(url, origin).href;
  } catch {
    return url;
  }
}

export function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return "";
  }
}

const ERROR_PAGES = new Set(["404.html", "410.html", "404/index.html", "410/index.html"]);

/** The site's own 404 and 410 pages are not content. */
export function isErrorPage(path: string): boolean {
  return ERROR_PAGES.has(path);
}

/** Templates, includes, and site data are not pages: their text is placeholders. */
export function isPrivatePath(path: string): boolean {
  return /^(?:_inc|_templates|\.flagstage)\//.test(path);
}
