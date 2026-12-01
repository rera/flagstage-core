import { readAttributes } from "../facts";
import type { Claim } from "../types";

/** A custom tag as discovery writes it, before the settings schema fills in the defaults. */
export type FoundTag = {
  id: string;
  name: string;
  src?: string;
  inline?: string;
  attrs?: Record<string, string>;
  /** Found tags start off, so a person reviews each one before it runs. */
  enabled: false;
  order: number;
};

const SCRIPT_OPEN = /^<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i;
const SCRIPT_CLOSE = /<\/script\s*>$/i;
const JS_TYPES = new Set(["", "text/javascript", "application/javascript", "module"]);
const MAX_INLINE = 20_000;

/**
 * Hosts that serve libraries a page's own scripts depend on, and consent
 * managers, which must run before any consent exists. Neither is a tag that can
 * wait for the visitor: a library that loads late breaks the scripts after it,
 * and a consent manager that waits for consent never asks.
 */
const NOT_A_TAG =
  /(?:^|\.)(?:cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|code\.jquery\.com|ajax\.googleapis\.com|ajax\.aspnetcdn\.com|maxcdn\.bootstrapcdn\.com|stackpath\.bootstrapcdn\.com|cdn\.polyfill\.io|polyfill\.io|fonts\.googleapis\.com|kit\.fontawesome\.com|use\.fontawesome\.com|use\.typekit\.net|cookielaw\.org|privacy-center\.org|consensu\.org)$|cookiebot|onetrust|osano|usercentrics|trustarc|iubenda|termly|cookieyes|cookiefirst|didomi|cookie-?consent|consentmanager/i;

/** A script that creates another script element, which is how tag snippets load their vendor. */
const LOADS_SCRIPT = /createElement\(\s*['"]script['"]\s*\)/i;
/** Run from the loader after the page has parsed, `document.write` would replace the whole page. */
const WRITES_DOCUMENT = /document\s*\.\s*write(?:ln)?\s*\(/i;
const URL_HOST = /(?:https?:)?\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?::\d+)?(?:\/|['"])/gi;
/** Second-level labels under a country code that are not a site's own name, as in `example.co.uk`. */
const SHARED_SECOND_LEVEL = new Set(["ac", "co", "com", "edu", "gov", "net", "org"]);

/**
 * The domain the site was registered under, such as `example.com` for
 * `blog.example.com`. Every host under it counts as the site's own, so a
 * site imported from a subdomain keeps the scripts it serves from its other
 * subdomains.
 */
export function siteBase(sourceUrl: string | undefined): string | null {
  if (!sourceUrl) return null;
  let host: string;
  try {
    host = new URL(sourceUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  const labels = host.split(".");
  if (labels.length <= 2 || /^[\d.]+$/.test(host)) return host;
  const tld = labels.at(-1) ?? "";
  const second = labels.at(-2) ?? "";
  const keep = tld.length === 2 && SHARED_SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

function thirdParty(host: string, base: string): boolean {
  const own = host.replace(/^www\./, "");
  return own !== base && !own.endsWith(`.${base}`) && !NOT_A_TAG.test(host);
}

function hostOfSrc(src: string, base: string): { host: string; url: string } | null {
  const full = src.startsWith("//") ? `https:${src}` : src;
  if (!/^https:\/\//i.test(full)) return null;
  try {
    const host = new URL(full).hostname.toLowerCase();
    return thirdParty(host, base) ? { host, url: full } : null;
  } catch {
    return null;
  }
}

function inlineHost(text: string, base: string): string | null {
  if (!LOADS_SCRIPT.test(text) || WRITES_DOCUMENT.test(text)) return null;
  for (const match of text.matchAll(URL_HOST)) {
    const host = (match[1] ?? "").toLowerCase();
    if (host && thirdParty(host, base)) return host;
  }
  return null;
}

function hash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(6, "0").slice(0, 6);
}

/** Two copies of the same snippet are one tag. */
export function tagKey(tag: Pick<FoundTag, "src" | "inline" | "attrs">): string {
  const attrs = Object.entries(tag.attrs ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([tag.src ?? null, tag.inline ?? null, attrs]);
}

/**
 * A third-party script from a page: one with an https `src` on another host
 * that already loads `async`, `defer`, or as a module, or an inline snippet
 * that loads a script from another host. A script that loads in place is not
 * found, because the scripts after it may call it, and the loader runs tags
 * later. Neither is a snippet that uses `document.write`, nor scripts inside
 * comments, JSON-LD and other data blocks, libraries, and consent managers.
 * The result keeps the script's own attributes, so a vendor that reads
 * `data-` settings or needs `crossorigin` still gets them. `async` and
 * `defer` are dropped, because the loader sets timing. The tag is off, so
 * nothing runs until a person has looked at it and turned it on.
 */
export function customTagFrom(element: string, sourceUrl: string | undefined): FoundTag | null {
  const base = siteBase(sourceUrl);
  if (!base) return null;
  const open = SCRIPT_OPEN.exec(element);
  if (!open) return null;
  const attrs = readAttributes(open[1] ?? "");
  if (!JS_TYPES.has((attrs.get("type") ?? "").trim().toLowerCase())) return null;
  const rawSrc = (attrs.get("src") ?? "").trim();
  const kept: Record<string, string> = {};
  for (const [name, value] of attrs) {
    if (name === "src" || name === "async" || name === "defer" || name === "nonce") continue;
    if (!/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/.test(name) || value.length > 2000) return null;
    kept[name] = value;
  }
  const withAttrs = Object.keys(kept).length > 0 ? { attrs: kept } : {};

  if (rawSrc) {
    const type = (attrs.get("type") ?? "").trim().toLowerCase();
    if (!attrs.has("async") && !attrs.has("defer") && type !== "module") return null;
    const found = hostOfSrc(rawSrc, base);
    if (!found) return null;
    const tag = { src: found.url, ...withAttrs };
    return { id: tagId(found.host, tag), name: found.host, ...tag, enabled: false, order: 0 };
  }
  const inline = element.slice(open[0].length).replace(SCRIPT_CLOSE, "").trim();
  if (inline === "" || inline.length > MAX_INLINE) return null;
  const host = inlineHost(inline, base);
  if (!host) return null;
  const tag = { inline, ...withAttrs };
  return { id: tagId(host, tag), name: host, ...tag, enabled: false, order: 0 };
}

function tagId(host: string, tag: Pick<FoundTag, "src" | "inline" | "attrs">): string {
  const slug = host
    .replace(/^www\./, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 22)
    .replace(/-+$/g, "");
  return `${/^[a-z]/.test(slug) ? slug : `t-${slug}`}-${hash(tagKey(tag))}`;
}

/**
 * The custom tags the claims found, once each, in the order they appear: pages
 * by path, then position in the page. `order` is that position, so the tags
 * load in the order the source site had them.
 */
export function collectCustomTags(claims: readonly Claim[]): FoundTag[] {
  const ordered = [...claims].sort(
    (a, b) =>
      a.page.localeCompare(b.page) ||
      (a.region?.kind === "range" ? a.region.start : 0) -
        (b.region?.kind === "range" ? b.region.start : 0)
  );
  const seen = new Set<string>();
  const tags: FoundTag[] = [];
  for (const claim of ordered) {
    const list = claim.config?.customTags;
    if (!Array.isArray(list)) continue;
    for (const tag of list as FoundTag[]) {
      const key = tagKey(tag);
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push({ ...tag, order: tags.length });
    }
  }
  return tags;
}
