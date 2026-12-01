import { publicUrl, readAttributes } from "../facts";
import type { Claim } from "../types";
import { normalizePath } from "./tags-conditions";
import { PATH_PATTERN } from "./tags-rules";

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
  /** Set when the tags are collapsed from per-page snippets: the pages it runs on. */
  conditions?: { include: { paths: string[] } };
  /**
   * Only on a tag as one page's claim carries it. `template` is the inline
   * code with each string that is the page's own address replaced by a mark.
   * It never reaches the settings.
   */
  perPage?: { path: string; template: string };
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
/** The host a string starts with when the string is a web address: `https://host/`, `//host/`, or `http://host`. */
const ADDRESS_HOST = /^(?:https?:)?\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?::\d+)?(?:[/?#]|$)/i;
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

function ownHost(host: string, base: string): boolean {
  const own = host.replace(/^www\./, "");
  return own === base || own.endsWith(`.${base}`);
}

function thirdParty(host: string, base: string): boolean {
  return !ownHost(host, base) && !NOT_A_TAG.test(host);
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

/** The string literal that starts `text`, with quotes of either kind or a backtick string with no placeholders. */
function literalAt(text: string): string | null {
  const match =
    /^(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.|\$(?!\{))*)`)/.exec(text);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What a script assigns to the `src` of the elements it creates, as the text
 * of each address. Only a plain string, or a name that is set once to a plain
 * string, can be read. Anything built at run time returns null, so the script
 * is left alone.
 */
function assignedSources(text: string): string[] | null {
  const created = [
    ...text.matchAll(
      /([A-Za-z_$][\w$]*)\s*=\s*(?:[\w$]+\s*\.\s*)*createElement\(\s*['"]script['"]\s*\)/g
    )
  ].map((match) => match[1] ?? "");
  if (created.length === 0) return null;
  const sources: string[] = [];
  for (const name of new Set(created)) {
    const own = escapeRegex(name);
    const writes = [
      ...text.matchAll(new RegExp(`(?<![\\w$.])${own}\\s*\\.\\s*src\\s*=(?!=)\\s*`, "g")),
      ...text.matchAll(
        new RegExp(`(?<![\\w$.])${own}\\s*\\.\\s*setAttribute\\(\\s*['"]src['"]\\s*,\\s*`, "g")
      )
    ];
    for (const write of writes) {
      const value = text.slice(write.index + write[0].length);
      let literal = literalAt(value);
      if (literal === null) {
        const variable = /^([A-Za-z_$][\w$]*)\s*(?:[;,)}]|$)/.exec(value)?.[1];
        const defined = variable
          ? [
              ...text.matchAll(
                new RegExp(`(?<![\\w$.])${escapeRegex(variable)}\\s*=(?!=)\\s*`, "g")
              )
            ]
          : [];
        const only = defined.length === 1 ? defined[0] : undefined;
        literal = only ? literalAt(text.slice(only.index + only[0].length)) : null;
      }
      if (literal === null) return null;
      sources.push(literal);
    }
  }
  return sources.length > 0 ? sources : null;
}

/**
 * The third-party host an inline snippet loads, read from the address it
 * assigns to the `src` of the script element it creates. A snippet that only
 * mentions another host, or builds the address at run time, is not a tag.
 */
function inlineHost(text: string, base: string): string | null {
  if (!LOADS_SCRIPT.test(text) || WRITES_DOCUMENT.test(text)) return null;
  const sources = assignedSources(text);
  if (!sources) return null;
  const hosts: string[] = [];
  for (const source of sources) {
    const host = ADDRESS_HOST.exec(source)?.[1]?.toLowerCase();
    if (!host || !thirdParty(host, base)) return null;
    hosts.push(host);
  }
  return hosts[0] ?? null;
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
export function customTagFrom(
  element: string,
  sourceUrl: string | undefined,
  pagePath?: string
): FoundTag | null {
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
  const perPage =
    pagePath === undefined
      ? null
      : pageTemplate(inline, pagePath, new URL(sourceUrl as string).origin);
  return {
    id: tagId(host, tag),
    name: host,
    ...tag,
    enabled: false,
    order: 0,
    ...(perPage ? { perPage } : {})
  };
}

const URL_MARK = "\u0000page-url\u0000";
const PATH_MARK = "\u0000page-path\u0000";
/** The page's path in the form the build gives it: `/x`, `/x/`, and `/x/index.html` are all `/x/`. */
const PAGE_PATH =
  'window.location.pathname.replace(/\\/index\\.html$/,"/").replace(/\\/([^/.]+)$/,"/$1/")';
/** What each mark becomes once snippets are collapsed: the page's address as the visitor's browser has it. */
const MARK_CODE: Array<[string, string]> = [
  [URL_MARK, `(window.location.origin+${PAGE_PATH})`],
  [PATH_MARK, `(${PAGE_PATH})`]
];

/**
 * Whether a string is the page's own address, written exactly as the source
 * site serves it: its public path, or its public path on the site's own
 * origin. Anything else is not the page's own, such as a query, a fragment,
 * another host, another spelling of the path, or the home page (which every
 * page links to).
 */
function ownAddress(value: string, publicPath: string, origin: string): "url" | "path" | null {
  if (normalizePath(publicPath) === "/") return null;
  if (value === publicPath) return "path";
  return value === origin + publicPath ? "url" : null;
}

/** A string that names a property, as in `{ "/x/": 1 }`, is not a value. */
function isObjectKey(code: string, start: number, end: number): boolean {
  const before = code.slice(0, start).trimEnd().slice(-1);
  return (before === "{" || before === ",") && code.slice(end).trimStart().startsWith(":");
}

/**
 * An inline snippet with each string that is the page's own address replaced
 * by a mark, or null when it has none. It reads string literals only, and it
 * gives up on code it cannot read with certainty: a template string, an
 * unfinished string, or a comment left open.
 */
function pageTemplate(
  code: string,
  pagePath: string,
  origin: string
): { path: string; template: string } | null {
  const publicPath = publicUrl(pagePath);
  // A path the browser would report differently (non-ASCII, a space) cannot match. A `%` already in the path is an escape the browser keeps.
  if (encodeURI(publicPath).replace(/%25/g, "%") !== publicPath) return null;
  const page = normalizePath(publicPath);
  if (page === "/") return null;
  let out = "";
  let from = 0;
  let found = 0;
  let at = 0;
  while (at < code.length) {
    const char = code[at];
    if (char === "`") return null;
    if (char === "/" && code[at + 1] === "/") {
      const end = code.indexOf("\n", at);
      at = end === -1 ? code.length : end;
    } else if (char === "/" && code[at + 1] === "*") {
      const end = code.indexOf("*/", at + 2);
      if (end === -1) return null;
      at = end + 2;
    } else if (char === "'" || char === '"') {
      let end = at + 1;
      while (end < code.length && code[end] !== char) {
        if (code[end] === "\n") return null;
        end += code[end] === "\\" ? 2 : 1;
      }
      if (end >= code.length) return null;
      const kind = isObjectKey(code, at, end + 1)
        ? null
        : ownAddress(code.slice(at + 1, end), publicPath, origin);
      if (kind) {
        out += code.slice(from, at) + (kind === "url" ? URL_MARK : PATH_MARK);
        from = end + 1;
        found += 1;
      }
      at = end + 1;
    } else {
      at += 1;
    }
  }
  return found > 0 ? { path: page, template: out + code.slice(from) } : null;
}

export const SCRIPT = /<script\b[^>]*?(?:\/>|>[\s\S]*?<\/script\s*>)/gi;

/** Where a script is not live: inside a comment, a `noscript`, or a `template`. */
export function unlivePlaces(html: string): Array<[number, number]> {
  const places: Array<[number, number]> = [];
  for (const pattern of [
    /<!--[\s\S]*?(?:-->|$)/g,
    /<noscript\b[^>]*>[\s\S]*?(?:<\/noscript\s*>|$)/gi,
    /<template\b[^>]*>[\s\S]*?(?:<\/template\s*>|$)/gi
  ]) {
    for (const match of html.matchAll(pattern)) {
      places.push([match.index, match.index + match[0].length]);
    }
  }
  return places;
}

const QUOTED_ADDRESS =
  /(?<=['"])(?:https?:)?\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d+)?[^'"\s\\)]*/gi;

/**
 * The third-party address a loader snippet that was not made a tag works
 * from, or undefined when it loads only first-party files. The snippet builds
 * the script's `src` in a way the import cannot read, such as joining an
 * address passed in as an argument, so the first third-party address in its
 * code is the best answer for a person to review.
 */
function unreadableLoaderAddress(code: string, base: string): string | undefined {
  const sources = assignedSources(code);
  const places = sources ?? [];
  const resolved = places.find((source) => {
    const host = ADDRESS_HOST.exec(source)?.[1]?.toLowerCase();
    return host !== undefined && thirdParty(host, base);
  });
  if (resolved) return resolved;
  const calls = (code.match(/createElement\s*\(/g) ?? []).length;
  const bound = [
    ...code.matchAll(
      /[A-Za-z_$][\w$]*\s*=\s*(?:[\w$]+\s*\.\s*)*createElement\(\s*['"]script['"]\s*\)/g
    )
  ].length;
  if (sources !== null && calls === bound) return undefined;
  for (const match of code.matchAll(QUOTED_ADDRESS)) {
    const host = ADDRESS_HOST.exec(match[0])?.[1]?.toLowerCase();
    if (host && thirdParty(host, base)) return match[0];
  }
  return undefined;
}

export type SyncScript = { host: string; src: string; start: number; end: number };

/**
 * Third-party scripts a page loads in place: a script with an address on
 * another host and no `async`, `defer`, or `type="module"`, and a snippet that
 * writes such a script with `document.write`. They are not made tags, because
 * the scripts after them may call them, so they stay in the page and run
 * before the visitor can choose. A library host and a consent manager are not
 * listed, because the page needs those first. A script in a comment or a
 * `noscript` is not live.
 */
export function syncThirdPartyScripts(html: string, sourceUrl: string | undefined): SyncScript[] {
  const base = siteBase(sourceUrl);
  if (!base) return [];
  const skip = unlivePlaces(html);
  const found: SyncScript[] = [];
  for (const match of html.matchAll(SCRIPT)) {
    const start = match.index;
    if (skip.some(([from, to]) => start >= from && start < to)) continue;
    const element = match[0];
    const open = SCRIPT_OPEN.exec(element);
    if (!open) continue;
    const attrs = readAttributes(open[1] ?? "");
    const type = (attrs.get("type") ?? "").trim().toLowerCase();
    if (!JS_TYPES.has(type)) continue;
    const src = (attrs.get("src") ?? "").trim();
    let address: string | undefined;
    if (src) {
      if (attrs.has("async") || attrs.has("defer") || type === "module") continue;
      address = src;
    } else {
      const code = element.slice(open[0].length).replace(SCRIPT_CLOSE, "");
      if (WRITES_DOCUMENT.test(code)) {
        address = /<script\b[^>]*?\ssrc\s*=\s*\\?["']?((?:https?:)?\/\/[^"'\\\s>]+)/i.exec(
          code
        )?.[1];
      } else if (LOADS_SCRIPT.test(code) && inlineHost(code, base) === null) {
        address = unreadableLoaderAddress(code, base);
      }
    }
    const host = address ? ADDRESS_HOST.exec(address)?.[1]?.toLowerCase() : undefined;
    if (!address || !host || !thirdParty(host, base)) continue;
    found.push({
      host,
      src: address.startsWith("//") ? `https:${address}` : address,
      start,
      end: start + element.length
    });
  }
  return found;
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
 *
 * Snippets that differ from page to page only by the page's own address are
 * one tag. It reads the address from the browser, and `include.paths` lists
 * the pages it came from, so it runs only there. That needs the same snippet
 * on at least two pages, and an address that is a plain path. When anything
 * else differs between pages, or a page's path cannot be a condition, each
 * page's snippet stays its own tag.
 */
export function collectCustomTags(claims: readonly Claim[]): FoundTag[] {
  const ordered = [...claims].sort(
    (a, b) =>
      a.page.localeCompare(b.page) ||
      (a.region?.kind === "range" ? a.region.start : 0) -
        (b.region?.kind === "range" ? b.region.start : 0)
  );
  const lists = ordered.map((claim) => {
    const list = claim.config?.customTags;
    return Array.isArray(list) ? (list as FoundTag[]) : [];
  });

  const groups = new Map<string, { first: FoundTag; paths: Set<string> }>();
  for (const tag of lists.flat()) {
    if (!tag.perPage) continue;
    const key = tagKey({ inline: tag.perPage.template, attrs: tag.attrs });
    const group = groups.get(key) ?? { first: tag, paths: new Set<string>() };
    group.paths.add(tag.perPage.path);
    groups.set(key, group);
  }
  const plainKeys = new Set(
    lists
      .flat()
      .filter((tag) => !tag.perPage)
      .map((tag) => tagKey(tag))
  );
  const collapsed = new Map<string, FoundTag>();
  for (const [key, { first, paths }] of groups) {
    const merged = collapse(first, [...paths].sort());
    if (merged && !plainKeys.has(tagKey(merged))) collapsed.set(key, merged);
  }

  const seen = new Set<string>();
  const tags: FoundTag[] = [];
  for (const tag of lists.flat()) {
    const group = tag.perPage ? tagKey({ inline: tag.perPage.template, attrs: tag.attrs }) : null;
    const merged = group === null ? undefined : collapsed.get(group);
    const plain = omitPerPage(tag);
    const key = merged && group !== null ? `page:${group}` : tagKey(plain);
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push({ ...(merged ?? plain), order: tags.length });
  }
  return tags;
}

function omitPerPage(tag: FoundTag): FoundTag {
  const { perPage: _perPage, ...rest } = tag;
  return rest;
}

/** One tag for the pages of a group, or null when they cannot be a path condition. */
function collapse(first: FoundTag, paths: string[]): FoundTag | null {
  if (!first.perPage || paths.length < 2) return null;
  if (
    !paths.every((path) => PATH_PATTERN.test(path) && !path.includes("*") && path.length <= 300)
  ) {
    return null;
  }
  let inline = first.perPage.template;
  for (const [mark, code] of MARK_CODE) inline = inline.split(mark).join(code);
  if (inline.length > MAX_INLINE) return null;
  const rest = omitPerPage(first);
  const tag = { inline, ...(rest.attrs ? { attrs: rest.attrs } : {}) };
  return {
    ...rest,
    id: tagId(first.name, tag),
    inline,
    conditions: { include: { paths } }
  };
}
