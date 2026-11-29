import { readAttributes } from "../facts";

import { providerForUrl } from "./providers";

/**
 * What publish keeps of an oEmbed answer. It holds only values this code
 * checked: a player address on a host the service is allowed to serve from,
 * never the markup the service sent.
 */
export type ResolvedEmbed = {
  v: 1;
  /** The address that was resolved. */
  url: string;
  provider: { id: string | null; name: string };
  title: string;
  author?: string;
  /** Present when the service gave a player Flagstage may load. */
  player?: {
    /** The service's own player address, before privacy rewriting. */
    src: string;
    /** Width over height, as `16/9`. Used unless `height` is set. */
    ratio?: string;
    /** Fixed height in pixels, for players that are wide and short. */
    height?: number;
  };
  /** Where the service's thumbnail is. Publish copies it into the site. */
  thumbnailUrl?: string;
  thumbnailWidth?: number;
  thumbnailHeight?: number;
};

const MAX_TEXT = 300;

function text(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== "string") return "";
  const printable = Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? " " : char;
  }).join("");
  return printable.replace(/\s+/g, " ").trim().slice(0, max);
}

function size(value: unknown): number | undefined {
  const number = typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number >= 1 && number <= 10_000
    ? Math.round(number)
    : undefined;
}

function absolute(value: unknown, base?: string): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const url = new URL(
      value.trim().startsWith("//") ? `https:${value.trim()}` : value.trim(),
      base
    );
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (url.username !== "" || url.password !== "") return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** The oEmbed request for a page: the endpoint with `url`, `format=json`, and a width. */
export function oembedRequestUrl(endpoint: string, pageUrl: string): string {
  const url = new URL(endpoint);
  url.searchParams.set("url", pageUrl);
  url.searchParams.set("format", "json");
  url.searchParams.set("maxwidth", "1280");
  return url.href;
}

const OEMBED_TYPES = new Set(["application/json+oembed", "text/json+oembed"]);

/**
 * The oEmbed endpoint a page advertises with
 * `<link rel="alternate" type="application/json+oembed" href="...">`.
 * Only JSON is read. A relative address is resolved against the page's own.
 */
export function discoverOembedEndpoint(html: string, pageUrl: string): string | null {
  for (const tag of html.slice(0, 512 * 1024).matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = readAttributes(tag[1] ?? "");
    const rel = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("alternate")) continue;
    if (!OEMBED_TYPES.has((attrs.get("type") ?? "").toLowerCase())) continue;
    const href = absolute(attrs.get("href"), pageUrl);
    if (href) return href;
  }
  return null;
}

/** The hosts a discovered service's player may load from: the page's and the endpoint's. */
export function discoveredFrameHosts(pageUrl: string, endpoint: string): string[] {
  return [...new Set([new URL(pageUrl).hostname, new URL(endpoint).hostname])];
}

/**
 * The first iframe in oEmbed HTML, if it is one Flagstage may load: https,
 * no login in the address, the default port, and a host in `frameHosts`. The
 * rest of the markup, including any script, is never used.
 */
export function sanitizeFrame(
  html: unknown,
  frameHosts: readonly string[]
): { src: string; width?: number; height?: number } | null {
  if (typeof html !== "string" || html.length > 50_000) return null;
  const tag = /<iframe\b([^>]*)>/i.exec(html);
  if (!tag) return null;
  const attrs = readAttributes(tag[1] ?? "");
  const raw = (attrs.get("src") ?? "").trim();
  let url: URL;
  try {
    url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }
  if (!frameHosts.includes(url.hostname)) return null;
  const width = size(attrs.get("width"));
  const height = size(attrs.get("height"));
  return { src: url.href, ...(width ? { width } : {}), ...(height ? { height } : {}) };
}

/**
 * Turn an oEmbed JSON answer into what publish keeps. `frameHosts` says where
 * the service's player may load from. Returns null when the answer is not an
 * oEmbed object at all. An answer with no usable player still gives a title and
 * thumbnail, so the page gets a link card.
 */
export function embedFromOembed(input: {
  pageUrl: string;
  json: unknown;
  provider: { id: string | null; name: string };
  frameHosts: readonly string[];
}): ResolvedEmbed | null {
  const { json } = input;
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const data = json as Record<string, unknown>;
  const kind = text(data.type, 20).toLowerCase();
  const title = text(data.title);
  const author = text(data.author_name, 200);
  const name = text(data.provider_name, 100) || input.provider.name;
  let thumbnailUrl = absolute(data.thumbnail_url);
  let thumbnailWidth = size(data.thumbnail_width);
  let thumbnailHeight = size(data.thumbnail_height);
  if (!thumbnailUrl && kind === "photo") {
    thumbnailUrl = absolute(data.url);
    thumbnailWidth = size(data.width);
    thumbnailHeight = size(data.height);
  }
  const embed: ResolvedEmbed = {
    v: 1,
    url: input.pageUrl,
    provider: { id: input.provider.id, name: name || new URL(input.pageUrl).hostname },
    title,
    ...(author ? { author } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(thumbnailUrl && thumbnailWidth ? { thumbnailWidth } : {}),
    ...(thumbnailUrl && thumbnailHeight ? { thumbnailHeight } : {})
  };
  if (kind !== "video" && kind !== "rich") return embed;
  const frame = sanitizeFrame(data.html, input.frameHosts);
  if (!frame) return embed;
  const width = size(data.width) ?? frame.width;
  const height = size(data.height) ?? frame.height;
  const rawWidth = typeof data.width === "string" ? data.width : "";
  const fixedHeight = !width && height && (rawWidth === "" || rawWidth.endsWith("%"));
  embed.player = {
    src: frame.src,
    ...(fixedHeight && height <= 2000
      ? { height }
      : { ratio: width && height ? `${width}/${height}` : "16/9" })
  };
  return embed;
}

/** The provider for an address: a known service, or a discovered one named by its host. */
export function providerInfo(pageUrl: string): { id: string | null; name: string } {
  const known = providerForUrl(pageUrl);
  if (known) return { id: known.id, name: known.label };
  return { id: null, name: new URL(pageUrl).hostname.replace(/^www\./, "") };
}
