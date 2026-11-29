import type { AssetMap } from "../assets";
import { decodeEntities, escapeHtml, readAttributes } from "../facts";
import type { ImageProvider, ImageSettings } from "./settings";
import {
  MAX_VARIANT_WIDTH,
  MIN_VARIANT_WIDTH,
  plannedWidths,
  resizableFormat,
  sourceFormatOf,
  variantMime,
  variantUrl,
  type VariantFormat,
  type VariantRef
} from "./variants";

/** Set to `off` on an `<img>` or `<picture>` to leave it exactly as written. */
export const IMAGE_OPT_OUT_ATTRIBUTE = "data-flagstage-image";

/** What is known about a stored image. The sha256 names its sized copies. */
export type ImageInfo = {
  sha256: string;
  width?: number;
  height?: number;
  contentType?: string;
  /** False when no sized copy can be made of it, such as an animated image. Its size is still used. */
  resizable?: boolean;
};

export type OptimizeContext = {
  settings: ImageSettings;
  /** The page's public address, such as `/news/story.html`. Relative sources resolve against it. */
  pageUrl: string;
  /** Old addresses of stored files, so a page that still names one finds its file. */
  assets: AssetMap;
  /** Facts about the image stored at a site path such as `/assets/a.jpg`. */
  lookup(path: string): ImageInfo | undefined;
  /**
   * Whether sized copies can be made at publish. When false the markup never
   * names one, so a page cannot point at a file that will not exist.
   */
  variants: boolean;
};

type Range = [number, number];

const IMG = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const IMG_ONE = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/i;
const SOURCE = /<source\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const PICTURE = /<picture\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/picture\s*>/gi;
const HIDDEN =
  /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<template\b[\s\S]*?<\/template\s*>|<textarea\b[\s\S]*?<\/textarea\s*>|<noscript\b[\s\S]*?<\/noscript\s*>/gi;
const NAV = /<nav\b[\s\S]*?<\/nav\s*>/gi;
const FOOTER = /<footer\b[\s\S]*?<\/footer\s*>/gi;
const HEADER = /<header\b[\s\S]*?<\/header\s*>/gi;
const SECTIONING = /<(article|section|main|aside)\b[\s\S]*?<\/\1\s*>/gi;

function ranges(html: string, pattern: RegExp): Range[] {
  const out: Range[] = [];
  for (const match of html.matchAll(pattern))
    out.push([match.index, match.index + match[0].length]);
  return out;
}

function within(list: readonly Range[], at: number): boolean {
  return list.some(([start, end]) => at >= start && at < end);
}

function attributesOf(tag: string): Map<string, string> {
  return readAttributes(tag.replace(/^<[a-z]+/i, "").replace(/>$/, ""));
}

function attribute(name: string, value: string | number): string {
  return ` ${name}="${escapeHtml(String(value))}"`;
}

function addAttributes(tag: string, additions: string): string {
  if (!additions) return tag;
  const closing = /(?<=[\s"'])\/>$|>$/.exec(tag)?.[0] ?? ">";
  const head = tag.slice(0, tag.length - closing.length).replace(/\s+$/, "");
  return `${head}${additions}${closing === "/>" ? " />" : ">"}`;
}

function absoluteUrl(value: string): URL | null {
  const full = value.startsWith("//") ? `https:${value}` : value;
  if (!/^https?:\/\//i.test(full)) return null;
  try {
    return new URL(full);
  } catch {
    return null;
  }
}

/** The site path a source points at, or null for an address on another host. */
export function sitePathOf(src: string, pageUrl: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return null;
  try {
    return decodeURIComponent(new URL(src, `https://site.invalid${pageUrl}`).pathname);
  } catch {
    return null;
  }
}

/** The stored file a source names: by its path on the site, or by an old address from an import. */
function storedPathOf(src: string, pageUrl: string, assets: AssetMap): string | null {
  const own = sitePathOf(src, pageUrl);
  if (own) return own;
  const moved = assets.urls[src];
  return moved ? sitePathOf(moved, pageUrl) : null;
}

function hostMatches(host: string, rule: string): boolean {
  const wanted = rule.trim().toLowerCase();
  return Boolean(wanted) && (host === wanted || host.endsWith(`.${wanted}`));
}

type Candidate = { url: string; descriptor: string };

function parseSrcset(value: string): Candidate[] | null {
  const out: Candidate[] = [];
  for (const part of value.split(",")) {
    const bits = part.trim().split(/\s+/).filter(Boolean);
    if (bits.length === 0) continue;
    if (bits.length > 2) return null;
    out.push({ url: bits[0] as string, descriptor: bits[1] ?? "" });
  }
  return out.length > 0 ? out : null;
}

/** Site paths of the stored images a page names. Resolve them before {@link optimizeImages}. */
export function localImagePaths(html: string, pageUrl: string, assets: AssetMap): string[] {
  if (!/<img\b/i.test(html)) return [];
  const hidden = ranges(html, HIDDEN);
  const found = new Set<string>();
  const add = (src: string | undefined) => {
    const value = src?.trim();
    if (!value || value.startsWith("data:")) return;
    const path = storedPathOf(value, pageUrl, assets);
    if (path) found.add(path);
  };
  for (const match of html.matchAll(/<(?:img|source)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    if (within(hidden, match.index)) continue;
    const attrs = attributesOf(match[0]);
    add(attrs.get("src"));
    for (const candidate of parseSrcset(attrs.get("srcset") ?? "") ?? []) add(candidate.url);
  }
  return [...found].sort();
}

type Zone = "top" | "content" | "footer";

type Placement = { zone: Zone };

type Scan = {
  items: Array<{ start: number; end: number; html: string; picture: boolean; zone: Zone }>;
};

function scan(html: string): Scan {
  const hidden = ranges(html, HIDDEN);
  const pictures = ranges(html, PICTURE).filter(([start]) => !within(hidden, start));
  const navs = ranges(html, NAV);
  const footers = ranges(html, FOOTER);
  const sectioned = ranges(html, SECTIONING);
  const banners = ranges(html, HEADER).filter(([start]) => !within(sectioned, start));
  const zoneAt = (at: number): Zone => {
    if (within(footers, at)) return "footer";
    if (within(navs, at) || within(banners, at)) return "top";
    return "content";
  };
  const items: Scan["items"] = [];
  for (const [start, end] of pictures) {
    items.push({ start, end, html: html.slice(start, end), picture: true, zone: zoneAt(start) });
  }
  for (const match of html.matchAll(IMG)) {
    if (within(hidden, match.index) || within(pictures, match.index)) continue;
    items.push({
      start: match.index,
      end: match.index + match[0].length,
      html: match[0],
      picture: false,
      zone: zoneAt(match.index)
    });
  }
  items.sort((a, b) => a.start - b.start);
  return { items };
}

type Resolved = { path: string; info: ImageInfo; format: VariantFormat };

function resolveStored(src: string, ctx: OptimizeContext): Resolved | null {
  const path = storedPathOf(src.trim(), ctx.pageUrl, ctx.assets);
  const info = path ? ctx.lookup(path) : undefined;
  if (!path || !info?.sha256 || !info.width || !info.height) return null;
  if (info.width < MIN_VARIANT_WIDTH || info.resizable === false) return null;
  const format = resizableFormat(sourceFormatOf(path, info.contentType));
  return format ? { path, info, format } : null;
}

function ref(resolved: Resolved, width: number, format: VariantFormat, ctx: OptimizeContext) {
  return {
    sha16: resolved.info.sha256.slice(0, 16),
    width,
    quality: ctx.settings.quality,
    format
  } satisfies VariantRef;
}

function modernFormats(source: VariantFormat, ctx: OptimizeContext): Array<"avif" | "webp"> {
  return ctx.settings.formats.filter((format) => format !== source);
}

function sourceTag(
  type: VariantFormat,
  srcset: string,
  extra: { sizes?: string; media?: string }
): string {
  return (
    `<source type="${variantMime(type)}"` +
    (extra.media ? attribute("media", extra.media) : "") +
    attribute("srcset", srcset) +
    (extra.sizes ? attribute("sizes", extra.sizes) : "") +
    ">"
  );
}

function widthDescriptor(candidate: Candidate): number | null {
  const match = /^(\d+)w$/.exec(candidate.descriptor);
  return match ? Number(match[1]) : null;
}

/**
 * Modern-format counterparts of a srcset that already exists. Each candidate
 * is a stored file of its own, so each gets a copy of itself. Null when any
 * candidate cannot be resolved: a partial list could pick a different image.
 */
function modernSrcsets(
  value: string,
  ctx: OptimizeContext
): Array<{ format: "avif" | "webp"; srcset: string }> | null {
  const candidates = parseSrcset(value);
  if (!candidates) return null;
  const resolved = candidates.map((candidate) => ({
    candidate,
    stored: resolveStored(candidate.url, ctx)
  }));
  if (resolved.some((item) => !item.stored)) return null;
  const out: Array<{ format: "avif" | "webp"; srcset: string }> = [];
  for (const format of ctx.settings.formats) {
    const parts: string[] = [];
    for (const { candidate, stored } of resolved) {
      if (!stored || stored.format === format) continue;
      const declared = widthDescriptor(candidate);
      const width = Math.min(
        declared ?? stored.info.width ?? MAX_VARIANT_WIDTH,
        stored.info.width ?? MAX_VARIANT_WIDTH,
        MAX_VARIANT_WIDTH
      );
      const descriptor = declared === null ? candidate.descriptor : `${width}w`;
      const url = variantUrl(ref(stored, width, format, ctx));
      parts.push(descriptor ? `${url} ${descriptor}` : url);
    }
    if (parts.length === resolved.length) out.push({ format, srcset: parts.join(", ") });
  }
  return out.length > 0 ? out : null;
}

function providerSrcset(src: string, settings: ImageSettings, intrinsic?: number): string | null {
  const url = absoluteUrl(src);
  if (!url) return null;
  const rule = settings.providers.find((item: ImageProvider) =>
    hostMatches(url.hostname.toLowerCase(), item.host)
  );
  if (!rule) return null;
  const all = [...new Set(settings.widths)].sort((a, b) => a - b);
  const widths = intrinsic ? all.filter((width) => width <= intrinsic) : all;
  const candidates = widths.map((width) => {
    const next = new URL(url);
    next.searchParams.set(rule.param || "w", String(width));
    return `${next.toString()} ${width}w`;
  });
  return candidates.length > 0 ? candidates.join(", ") : null;
}

function resizerSrcset(path: string, settings: ImageSettings, intrinsic?: number): string | null {
  if (!settings.resizer) return null;
  const all = [...new Set(settings.widths)].sort((a, b) => a - b);
  const widths = intrinsic ? all.filter((width) => width <= intrinsic) : all;
  const candidates = widths.map(
    (width) =>
      `${settings.resizer.replace("{src}", path).replace("{width}", String(width))} ${width}w`
  );
  if (intrinsic && !widths.includes(intrinsic)) candidates.push(`${path} ${intrinsic}w`);
  return candidates.length > 0 ? candidates.join(", ") : null;
}

/** The `sizes` to give a generated srcset: what the page says, then the image's own width, then the site's. */
function sizesFor(attrs: Map<string, string>, ctx: OptimizeContext): string {
  const given = attrs.get("sizes");
  if (given) return given;
  const shown = (attrs.get("width") ?? "").trim();
  return /^\d+$/.test(shown) && Number(shown) > 0
    ? `(max-width: ${shown}px) 100vw, ${shown}px`
    : ctx.settings.sizes;
}

/** A width or height in pixels. Zero for a percentage such as `100%`, which has no matching pixel size. */
function pixels(value: string | undefined): number {
  const text = (value ?? "").trim();
  return /^\d+(?:\.\d+)?(?:px)?$/i.test(text) ? Number.parseFloat(text) : 0;
}

function dimensions(attrs: Map<string, string>, info: ImageInfo | undefined): string {
  if (!info?.width || !info.height) return "";
  const hasWidth = attrs.has("width");
  const hasHeight = attrs.has("height");
  if (!hasWidth && !hasHeight) {
    return attribute("width", info.width) + attribute("height", info.height);
  }
  if (hasWidth && !hasHeight) {
    const width = pixels(attrs.get("width"));
    return width > 0 ? attribute("height", Math.round((width * info.height) / info.width)) : "";
  }
  if (hasHeight && !hasWidth) {
    const height = pixels(attrs.get("height"));
    return height > 0 ? attribute("width", Math.round((height * info.width) / info.height)) : "";
  }
  return "";
}

type State = { content: number };

/** Whether an image counts toward the ones that load right away. */
function meaningful(attrs: Map<string, string>, info: ImageInfo | undefined): boolean {
  const src = (attrs.get("src") ?? "").trim();
  if (!src || src.startsWith("data:")) return false;
  const declared = [attrs.get("width"), attrs.get("height")].map((value) =>
    Number.parseInt(value ?? "", 10)
  );
  if (declared.some((value) => value > 0 && value <= 2)) return false;
  return !(info?.width && info.width <= 2) && !(info?.height && info.height <= 2);
}

function loading(
  attrs: Map<string, string>,
  placement: Placement,
  state: State,
  ctx: OptimizeContext,
  info: ImageInfo | undefined
): string {
  const lazy =
    attribute("loading", "lazy") + (attrs.has("decoding") ? "" : attribute("decoding", "async"));
  const keep = attrs.has("loading");
  if (placement.zone === "top") return "";
  if (placement.zone === "footer") return keep ? "" : lazy;
  if (!meaningful(attrs, info)) return "";
  const position = state.content;
  state.content += 1;
  if (keep || position < ctx.settings.eager) return "";
  return lazy;
}

type Plain = { tag: string; sources: string };

/**
 * One `<img>`: add what is missing and never change what the page says, so
 * alt text, classes, and any `srcset` stay as written.
 */
function plainImage(
  tag: string,
  placement: Placement,
  state: State,
  ctx: OptimizeContext,
  inPicture: boolean
): Plain {
  const attrs = attributesOf(tag);
  const src = (attrs.get("src") ?? "").trim();
  if (!src || src.startsWith("data:")) return { tag, sources: "" };

  const path = storedPathOf(src, ctx.pageUrl, ctx.assets);
  const info = path ? ctx.lookup(path) : undefined;
  let additions = dimensions(attrs, info);
  let sources = "";

  if (!inPicture && !attrs.has("srcset")) {
    const format = path ? resizableFormat(sourceFormatOf(path, info?.contentType)) : null;
    const external = providerSrcset(src, ctx.settings, info?.width);
    const outside =
      !external && path && format && ctx.settings.resizer
        ? resizerSrcset(path, ctx.settings, info?.width)
        : null;
    const generated = external ?? outside;
    if (generated) {
      additions += attribute("srcset", generated);
      if (!attrs.has("sizes")) additions += attribute("sizes", ctx.settings.sizes);
    } else {
      const resolved = ctx.variants && !ctx.settings.resizer ? resolveStored(src, ctx) : null;
      if (resolved && !/[\s,]/.test(src)) {
        const sizes = sizesFor(attrs, ctx);
        const width = resolved.info.width as number;
        const widths = plannedWidths(ctx.settings.widths, width);
        const narrower = widths.filter((candidate) => candidate < width);
        const fallback = [
          ...narrower.map(
            (candidate) =>
              `${variantUrl(ref(resolved, candidate, resolved.format, ctx))} ${candidate}w`
          ),
          `${src} ${width}w`
        ];
        if (fallback.length > 1) {
          additions += attribute("srcset", fallback.join(", "));
          if (!attrs.has("sizes")) additions += attribute("sizes", sizes);
        }
        for (const format of modernFormats(resolved.format, ctx)) {
          const modernWidths = widths.map((candidate) => Math.min(candidate, MAX_VARIANT_WIDTH));
          const srcset = [...new Set(modernWidths)]
            .map(
              (candidate) => `${variantUrl(ref(resolved, candidate, format, ctx))} ${candidate}w`
            )
            .join(", ");
          sources += sourceTag(format, srcset, { sizes });
        }
      }
    }
  } else if (!inPicture && ctx.variants && !ctx.settings.resizer) {
    const modern = modernSrcsets(attrs.get("srcset") ?? "", ctx);
    const sizes = attrs.get("sizes");
    for (const item of modern ?? []) {
      sources += sourceTag(item.format, item.srcset, sizes ? { sizes } : {});
    }
  }

  additions += loading(attrs, placement, state, ctx, info);
  return { tag: addAttributes(tag, additions), sources };
}

function optimizePicture(
  html: string,
  placement: Placement,
  state: State,
  ctx: OptimizeContext
): string {
  const open = /^<picture\b(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(html)?.[0] ?? "";
  const close = /<\/picture\s*>$/i.exec(html)?.[0] ?? "";
  let inner = html.slice(open.length, html.length - close.length);
  const image = IMG_ONE.exec(inner);
  if (!image) return html;

  let modern = false;
  let before: { media: string } | null = null;
  let rewritten = "";
  let at = 0;
  for (const match of inner.matchAll(SOURCE)) {
    if (match.index > image.index) break;
    rewritten += inner.slice(at, match.index);
    at = match.index + match[0].length;
    const attrs = attributesOf(match[0]);
    const type = (attrs.get("type") ?? "").toLowerCase();
    if (type === "image/avif" || type === "image/webp") {
      modern = true;
      before = { media: attrs.get("media") ?? "" };
      rewritten += match[0];
      continue;
    }
    const counterpart = before !== null && before.media === (attrs.get("media") ?? "");
    before = null;
    const additions =
      !counterpart &&
      ctx.variants &&
      !ctx.settings.resizer &&
      (!type || /^image\/(?:jpeg|png)$/.test(type))
        ? modernSrcsets(attrs.get("srcset") ?? "", ctx)
        : null;
    if (additions) {
      modern = true;
      const extra = {
        ...(attrs.get("sizes") ? { sizes: attrs.get("sizes") as string } : {}),
        ...(attrs.get("media") ? { media: attrs.get("media") as string } : {})
      };
      for (const item of additions) rewritten += sourceTag(item.format, item.srcset, extra);
    }
    rewritten += match[0];
  }
  rewritten += inner.slice(at);
  inner = rewritten;

  const img = IMG_ONE.exec(inner);
  if (!img) return html;
  const plain = plainImage(img[0], placement, state, ctx, true);
  let trailing = "";
  if (!modern && ctx.variants && !ctx.settings.resizer) {
    const probe = attributesOf(img[0]);
    const resolved = resolveStored(probe.get("src") ?? "", ctx);
    if (resolved && !/[\s,]/.test(probe.get("src") ?? "")) {
      const sizes = sizesFor(probe, ctx);
      const widths = plannedWidths(ctx.settings.widths, resolved.info.width as number);
      for (const format of modernFormats(resolved.format, ctx)) {
        const srcset = [...new Set(widths.map((w) => Math.min(w, MAX_VARIANT_WIDTH)))]
          .map((w) => `${variantUrl(ref(resolved, w, format, ctx))} ${w}w`)
          .join(", ");
        trailing += sourceTag(format, srcset, { sizes });
      }
    }
  }
  const body =
    inner.slice(0, img.index) + trailing + plain.tag + inner.slice(img.index + img[0].length);
  return open + body + close;
}

/**
 * A lazy-loading script swaps these in for `src` and `srcset` later. A
 * generated srcset or `<source>` would win over the swapped-in image, and the
 * placeholder's size would be stamped on it, so such an image is left alone.
 */
const SCRIPTED_SOURCE = /^data-(?:lazy-?)?(?:src|srcset|original)$/;

function leftAlone(tag: string): boolean {
  const attrs = attributesOf(tag);
  if (attrs.get(IMAGE_OPT_OUT_ATTRIBUTE)?.toLowerCase() === "off") return true;
  return [...attrs.keys()].some((name) => SCRIPTED_SOURCE.test(name));
}

function optedOut(html: string): boolean {
  const open = /^<(?:picture|img)\b(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(html)?.[0] ?? "";
  if (leftAlone(open)) return true;
  const inner = /^<picture/i.test(open) ? IMG_ONE.exec(html)?.[0] : undefined;
  return inner ? leftAlone(inner) : false;
}

/**
 * Responsive, modern, and lazy markup for the images in a page.
 *
 * - A plain `<img>` of a stored raster image gets `width` and `height`, a
 *   `srcset` and `sizes` over the site's breakpoints, `<source>` elements for
 *   each modern format inside a `<picture>`, and `loading="lazy"` with
 *   `decoding="async"` below the fold.
 * - Existing responsive markup is kept as it is. A `srcset` or `<picture>`
 *   the page already has stays, and each of its stored sources gains a modern
 *   counterpart ahead of it.
 * - Images in the header and navigation load right away, the first body
 *   images do too, and images in the footer are always lazy, so the same
 *   header or footer is the same markup on every page.
 * - `data-flagstage-image="off"` leaves one image or picture untouched, and
 *   so does a `data-src` or `data-srcset` that a lazy-loading script reads.
 *
 * The sized files it names are made by publish from their names alone.
 * Running it on its own output changes nothing.
 */
export function optimizeImages(html: string, ctx: OptimizeContext): string {
  if (!/<img\b/i.test(html)) return html;
  const { items } = scan(html);
  if (items.length === 0) return html;
  const state: State = { content: 0 };
  let out = "";
  let at = 0;
  for (const item of items) {
    out += html.slice(at, item.start);
    at = item.end;
    if (optedOut(item.html)) {
      state.content += item.zone === "content" ? 1 : 0;
      out += item.html;
      continue;
    }
    if (item.picture) {
      out += optimizePicture(item.html, { zone: item.zone }, state, ctx);
    } else {
      const plain = plainImage(item.html, { zone: item.zone }, state, ctx, false);
      out += plain.sources ? `<picture>${plain.sources}${plain.tag}</picture>` : plain.tag;
    }
  }
  return out + html.slice(at);
}

const TAG = /<(?:source|img)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const SRCSET = /(\ssrcset\s*=\s*)(?:"([^"]*)"|'([^']*)')/i;

/**
 * Takes every reference to a file that does not exist out of a page: a
 * `<source>` that names one goes, and a `srcset` loses its entry. The image
 * itself stays, so the page shows the original rather than a broken link.
 */
export function dropVariants(html: string, missing: ReadonlySet<string>): string {
  if (missing.size === 0) return html;
  const named = (url: string) => missing.has(url.replace(/^\//, ""));
  return html.replace(TAG, (tag) => {
    const match = SRCSET.exec(tag);
    if (!match) return tag;
    const value = decodeEntities(match[2] ?? match[3] ?? "");
    const kept = value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part && !named(part.split(/\s+/)[0] ?? ""));
    if (kept.length === value.split(",").filter((part) => part.trim()).length) return tag;
    if (/^<source/i.test(tag)) return "";
    return kept.length > 0
      ? tag.replace(SRCSET, (_whole, lead: string) => `${lead}"${escapeHtml(kept.join(", "))}"`)
      : tag.replace(SRCSET, "");
  });
}
