/**
 * `xml` is an RSS or Atom feed, and `manifest` is a web app manifest. Only
 * their icons are media.
 */
export type MediaKind = "html" | "css" | "xml" | "manifest";

/**
 * Called with each address found in a media context, as the page spells it
 * with HTML entities decoded. Return the text to put in its place, or null to
 * leave it as written. A returned address replaces the original, fragment
 * included, so the caller keeps any fragment it wants.
 */
export type MediaVisit = (raw: string) => string | null;

/**
 * The attributes that load media, by tag. `a href`, `iframe src`, and
 * `script src` are not here: a link to another site is not media, and a
 * script is not a file to copy into the site. A caller that only rewrites
 * can ask for `a href` as well, to point a link at a file that was copied.
 */
const MEDIA_ATTRS: Readonly<Record<string, readonly string[]>> = {
  img: ["src", "srcset", "data-src", "data-srcset", "data-original", "data-lazy-src"],
  source: ["src", "srcset", "data-src", "data-srcset"],
  video: ["src", "poster", "data-src"],
  audio: ["src", "data-src"]
};

const SRCSET_ATTRS = new Set(["srcset", "data-srcset", "imagesrcset"]);

const SHARE_IMAGES = new Set([
  "og:image",
  "og:image:url",
  "og:image:secure_url",
  "twitter:image",
  "twitter:image:src"
]);

const ICON_RELS = new Set(["icon", "apple-touch-icon", "apple-touch-icon-precomposed"]);
const PRELOAD_MEDIA = new Set(["image", "font", "video", "audio"]);

const TAG = /<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g;
const STYLE_BLOCK = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;
const QUOTE = String.raw`(?:&quot;|&#0*39;|&#x0*27;|&apos;|["'])`;
const CSS_URL = new RegExp(
  String.raw`(url\(\s*${QUOTE}?)((?:(?!&quot;|&#0*39;|&#x0*27;|&apos;)[^"')\s])+?)(${QUOTE}?\s*\))`,
  "gi"
);
const ENTITY = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(quot|apos|lt|gt|amp));/gi;
const NAMED: Readonly<Record<string, string>> = {
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  amp: "&"
};

/** Decodes in one pass, so `&amp;#38;` stays `&#38;` and is not decoded twice. */
export function decodeEntities(value: string): string {
  return value.replace(ENTITY, (whole: string, decimal?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
      ? String.fromCodePoint(code)
      : whole;
  });
}

function escapeEntities(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

type Text = { decode: boolean };

function single(raw: string, text: Text, visit: MediaVisit): string | null {
  const value = raw.trim();
  if (!value) return null;
  const next = visit(text.decode ? decodeEntities(value) : value);
  return next === null ? null : text.decode ? escapeEntities(next) : next;
}

/**
 * Every address in an `srcset`. An address runs to the next space, so a comma
 * inside it, as in a `data:` URI, does not end it.
 */
function mapSrcset(raw: string, text: Text, visit: MediaVisit): string {
  const separators = /[\s,]+/y;
  const token = /\S+/y;
  const descriptors = /[^,]*/y;
  let out = "";
  let at = 0;
  while (at < raw.length) {
    separators.lastIndex = at;
    const gap = separators.exec(raw);
    if (gap) {
      out += gap[0];
      at += gap[0].length;
    }
    if (at >= raw.length) break;
    token.lastIndex = at;
    const found = token.exec(raw);
    if (!found) break;
    at += found[0].length;
    const trailing = /,+$/.exec(found[0])?.[0] ?? "";
    const url = found[0].slice(0, found[0].length - trailing.length);
    out += single(url, text, visit) ?? url;
    out += trailing;
    if (!trailing) {
      descriptors.lastIndex = at;
      const rest = descriptors.exec(raw);
      if (rest) {
        out += rest[0];
        at += rest[0].length;
      }
    }
  }
  return out;
}

/**
 * Every address in an `srcset` value as written, entities and all, with the
 * separators and descriptors kept byte for byte.
 */
export function mapSrcsetUrls(raw: string, visit: MediaVisit): string {
  return mapSrcset(raw, { decode: false }, visit);
}

const IMAGE_SET = /(?:-webkit-)?image-set\(/gi;
const SET_STRING = new RegExp(
  String.raw`(${QUOTE})((?:(?!&quot;|&#0*39;|&#x0*27;|&apos;)[^"'\s])+)(${QUOTE})`,
  "g"
);

/**
 * The quoted addresses in each `image-set()`. Its entries are strings or
 * `url()`s, and `mapCss` takes the `url()` ones, so a string that follows
 * `url(` is left to it. So is the media type in `type()`.
 */
function mapImageSets(css: string, text: Text, visit: MediaVisit): string {
  let out = "";
  let at = 0;
  for (const match of css.matchAll(IMAGE_SET)) {
    const start = match.index + match[0].length;
    if (start < at) continue;
    let depth = 1;
    let end = start;
    while (end < css.length && depth > 0) {
      const char = css[end];
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      end += 1;
    }
    if (depth !== 0) break;
    const body = css
      .slice(start, end - 1)
      .replace(
        SET_STRING,
        (whole: string, open: string, url: string, close: string, offset: number, all: string) => {
          if (/(?:url|type)\(\s*$/i.test(all.slice(Math.max(0, offset - 8), offset))) return whole;
          const next = single(url, text, visit);
          return next === null ? whole : `${open}${next}${close}`;
        }
      );
    out += css.slice(at, start) + body;
    at = end - 1;
  }
  return out + css.slice(at);
}

/** Every `url()` in CSS, except an `@import`, which names a stylesheet, and every address in an `image-set()`. */
function mapCss(css: string, text: Text, visit: MediaVisit): string {
  return mapImageSets(css, text, visit).replace(
    CSS_URL,
    (whole: string, open: string, url: string, close: string, offset: number, all: string) => {
      if (/@import\s*$/i.test(all.slice(Math.max(0, offset - 16), offset))) return whole;
      const next = single(url, text, visit);
      return next === null ? whole : `${open}${next}${close}`;
    }
  );
}

const XML_TEXT = /^(\s*)(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*?))(\s*)$/;
const FEED_ICON = /(<(icon|logo)(?:\s[^>]*)?>)([\s\S]*?)(<\/\2\s*>)/gi;
const FEED_IMAGE = /(<image(?=[\s>])[^>]*>)([\s\S]*?)(<\/image\s*>)/gi;
const FEED_IMAGE_URL = /(<url(?:\s[^>]*)?>)([\s\S]*?)(<\/url\s*>)/gi;
const PODCAST_IMAGE = /(<itunes:image\b[^>]*?\bhref\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
const MANIFEST_SRC = /("src"\s*:\s*)("(?:[^"\\]|\\.)*")/g;

function mapXmlText(inner: string, visit: MediaVisit): string {
  return inner.replace(
    XML_TEXT,
    (
      whole: string,
      lead: string,
      cdata: string | undefined,
      plain: string | undefined,
      trail: string
    ) => {
      const next = single(cdata ?? plain ?? "", { decode: cdata === undefined }, visit);
      if (next === null) return whole;
      return cdata === undefined ? `${lead}${next}${trail}` : `${lead}<![CDATA[${next}]]>${trail}`;
    }
  );
}

/** A feed's own icons: Atom `icon` and `logo`, the `url` of an RSS `image`, and a podcast's `itunes:image`. */
function mapFeed(xml: string, visit: MediaVisit): string {
  return xml
    .replace(
      FEED_ICON,
      (_whole: string, open: string, _name: string, inner: string, close: string) =>
        `${open}${mapXmlText(inner, visit)}${close}`
    )
    .replace(
      FEED_IMAGE,
      (_whole: string, open: string, inner: string, close: string) =>
        `${open}${inner.replace(
          FEED_IMAGE_URL,
          (_url: string, urlOpen: string, text: string, urlClose: string) =>
            `${urlOpen}${mapXmlText(text, visit)}${urlClose}`
        )}${close}`
    )
    .replace(PODCAST_IMAGE, (whole: string, open: string, double?: string, quoted?: string) => {
      const next = single(double ?? quoted ?? "", { decode: true }, visit);
      return next === null ? whole : `${open}"${next}"`;
    });
}

/** The `src` of each icon and screenshot in a web app manifest. */
function mapManifest(json: string, visit: MediaVisit): string {
  return json.replace(MANIFEST_SRC, (whole: string, key: string, literal: string) => {
    let value: unknown;
    try {
      value = JSON.parse(literal);
    } catch {
      return whole;
    }
    const raw = typeof value === "string" ? value.trim() : "";
    const next = raw ? visit(raw) : null;
    return next === null ? whole : `${key}${JSON.stringify(next)}`;
  });
}

type Attribute = { name: string; value: string; start: number; end: number };

function attributesOf(text: string): Attribute[] {
  const out: Attribute[] = [];
  for (const match of text.matchAll(ATTR)) {
    const name = match[1];
    const quoted = match[2] ?? match[3];
    const bare = match[4];
    const value = quoted ?? bare;
    if (!name || value === undefined) continue;
    const end = match.index + match[0].length - (bare === undefined ? 1 : 0);
    out.push({ name: name.toLowerCase(), value, start: end - value.length, end });
  }
  return out;
}

function mediaAttributes(
  tag: string,
  attributes: readonly Attribute[],
  links: boolean
): ReadonlySet<string> {
  const known = MEDIA_ATTRS[tag];
  if (known) return new Set(known);
  const get = (name: string) => attributes.find((item) => item.name === name)?.value ?? "";
  if (tag === "a") return links ? new Set(["href"]) : new Set();
  if (tag === "meta") {
    const label = (get("property") || get("name")).trim().toLowerCase();
    return SHARE_IMAGES.has(label) ? new Set(["content"]) : new Set();
  }
  if (tag === "link") {
    const rels = get("rel").toLowerCase().split(/\s+/);
    if (rels.some((rel) => ICON_RELS.has(rel))) return new Set(["href"]);
    if (rels.includes("preload") && PRELOAD_MEDIA.has(get("as").trim().toLowerCase())) {
      return new Set(["href", "imagesrcset"]);
    }
  }
  return new Set();
}

function mapTag(name: string, attributeText: string, visit: MediaVisit, links: boolean): string {
  const attributes = attributesOf(attributeText);
  const media = mediaAttributes(name.toLowerCase(), attributes, links);
  const html: Text = { decode: true };
  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (const attribute of attributes) {
    let next: string | null = null;
    if (attribute.name === "style") {
      const mapped = mapCss(attribute.value, html, visit);
      next = mapped === attribute.value ? null : mapped;
    } else if (media.has(attribute.name)) {
      if (SRCSET_ATTRS.has(attribute.name)) {
        const mapped = mapSrcset(attribute.value, html, visit);
        next = mapped === attribute.value ? null : mapped;
      } else {
        next = single(attribute.value, html, visit);
      }
    }
    if (next !== null) edits.push({ start: attribute.start, end: attribute.end, text: next });
  }
  let out = attributeText;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

/**
 * Walks the places a page, template, stylesheet, feed, or manifest loads media
 * from and calls `visit` for each address. In HTML: `img`, `source`, `video`,
 * and `audio` sources, `srcset` and the lazy-loading `data-*` attributes, a
 * video's poster, share images in `meta`, icons and image, font, video, and
 * audio preloads in `link`, and `url()` in `style` attributes and `<style>`
 * blocks. In CSS: `url()` and the addresses in `image-set()`. In a feed: its
 * icon and logo. In a web app manifest: the `src` of each icon and screenshot.
 * It never visits a link (`a href`) or a script, unless `links` is set. Set it
 * only to rewrite, so a link to an image that was copied points at the copy.
 *
 * Returns the text with each address `visit` replaced. Text `visit` did not
 * replace is returned byte for byte.
 */
export function mapMediaRefs(
  text: string,
  kind: MediaKind,
  visit: MediaVisit,
  options: { links?: boolean } = {}
): string {
  if (kind === "css") return mapCss(text, { decode: false }, visit);
  if (kind === "xml") return mapFeed(text, visit);
  if (kind === "manifest") return mapManifest(text, visit);
  const links = options.links === true;
  const tagged = text.replace(
    TAG,
    (whole: string, name: string, attributeText: string) =>
      `<${name}${mapTag(name, attributeText, visit, links)}>`
  );
  return tagged.replace(
    STYLE_BLOCK,
    (_whole: string, open: string, css: string, close: string) =>
      `${open}${mapCss(css, { decode: false }, visit)}${close}`
  );
}

/** The addresses `mapMediaRefs` would visit, as written. */
export function mediaRefsIn(text: string, kind: MediaKind): string[] {
  const found: string[] = [];
  mapMediaRefs(text, kind, (raw) => {
    found.push(raw);
    return null;
  });
  return found;
}
