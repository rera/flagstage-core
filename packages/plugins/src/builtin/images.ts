import { z } from "zod";

import { ASSET_MAP_PATH, parseAssetMap, type AssetMap } from "../assets";
import { escapeHtml, readAttributes } from "../facts";
import { registerPlugin } from "../registry";
import type { Claim, DiscoverClaim } from "../types";

export const IMAGES_PLUGIN_ID = "images";

const provider = z.object({
  host: z.string().describe("Host that resizes from a parameter, such as images.example.com."),
  param: z.string().default("w").describe("The width parameter, such as w or width.")
});

const settingsSchema = z.object({
  rehostHosts: z
    .array(z.string())
    .default([])
    .describe(
      "Other hosts whose images an import copies into the site, one per line. Files on the imported site's own host are always copied."
    ),
  providers: z
    .array(provider)
    .default([])
    .describe(
      "Image hosts that resize from a URL parameter, such as ?w=480. Images from these hosts get a srcset without being copied."
    ),
  resizer: z
    .string()
    .default("")
    .refine(
      (value) =>
        value === "" ||
        (/^(?:\/|https:\/\/)/.test(value) && value.includes("{src}") && value.includes("{width}")),
      "A resizer starts with / or https:// and contains {src} and {width}."
    )
    .describe(
      "Address of an image resizer for images stored in the site, such as https://img.example.com/w/{width}{src}. Leave empty for none."
    ),
  widths: z
    .array(z.number().int().min(16).max(8000))
    .default([480, 960, 1440])
    .describe("Widths in pixels for a generated srcset."),
  sizes: z
    .string()
    .default("(min-width: 960px) 960px, 100vw")
    .describe("The sizes attribute for a generated srcset."),
  eager: z
    .number()
    .int()
    .min(0)
    .max(20)
    .default(1)
    .describe("How many images at the top of each page load right away. The rest load lazily.")
});

type Settings = z.output<typeof settingsSchema>;
type Provider = z.output<typeof provider>;

const IMG = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const SKIPPED =
  /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<template\b[\s\S]*?<\/template\s*>|<textarea\b[\s\S]*?<\/textarea\s*>/gi;
const PICTURE = /<picture\b[\s\S]*?<\/picture\s*>/gi;
const NO_RESIZE = /\.(?:svg|gif|ico|avif)(?:[?#]|$)/i;

type Found = { start: number; end: number; tag: string; inPicture: boolean };

function skippedRanges(html: string, pattern: RegExp, needle?: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const match of html.matchAll(pattern)) {
    if (needle && !match[0].toLowerCase().includes(needle.toLowerCase())) continue;
    out.push([match.index, match.index + match[0].length]);
  }
  return out;
}

function within(ranges: Array<[number, number]>, at: number): boolean {
  return ranges.some(([start, end]) => at >= start && at < end);
}

function findImages(html: string): Found[] {
  if (!/<img\b/i.test(html)) return [];
  const skipped = skippedRanges(html, SKIPPED);
  const pictures = skippedRanges(html, PICTURE, "<source");
  const found: Found[] = [];
  for (const match of html.matchAll(IMG)) {
    if (within(skipped, match.index)) continue;
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      tag: match[0],
      inPicture: within(pictures, match.index)
    });
  }
  return found;
}

function attributesOf(tag: string): Map<string, string> {
  return readAttributes(tag.replace(/^<img\b/i, "").replace(/>$/, ""));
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

/** The site path an `src` points at, or null for an address on another host. */
function sitePathOf(src: string, pageUrl: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return null;
  try {
    return decodeURIComponent(new URL(src, `https://site.invalid${pageUrl}`).pathname);
  } catch {
    return null;
  }
}

function hostMatches(host: string, rule: string): boolean {
  const wanted = rule.trim().toLowerCase();
  return Boolean(wanted) && (host === wanted || host.endsWith(`.${wanted}`));
}

function widthsFor(settings: Settings, intrinsic: number | undefined): number[] {
  const all = [...new Set(settings.widths)].sort((a, b) => a - b);
  return intrinsic ? all.filter((width) => width <= intrinsic) : all;
}

function providerSrcset(src: string, settings: Settings, intrinsic?: number): string | null {
  const url = absoluteUrl(src);
  if (!url) return null;
  const rule = settings.providers.find((item) =>
    hostMatches(url.hostname.toLowerCase(), item.host)
  );
  if (!rule) return null;
  const candidates = widthsFor(settings, intrinsic).map((width) => {
    const next = new URL(url);
    next.searchParams.set(rule.param || "w", String(width));
    return `${next.toString()} ${width}w`;
  });
  return candidates.length > 0 ? candidates.join(", ") : null;
}

function resizable(path: string, contentType: string | undefined): boolean {
  if (NO_RESIZE.test(path)) return false;
  return !contentType || /^image\/(?:jpeg|png|webp)\b/i.test(contentType);
}

function resizerSrcset(
  path: string,
  settings: Settings,
  intrinsic: number | undefined
): string | null {
  if (!settings.resizer) return null;
  const widths = widthsFor(settings, intrinsic);
  const candidates = widths.map(
    (width) =>
      `${settings.resizer.replace("{src}", path).replace("{width}", String(width))} ${width}w`
  );
  if (intrinsic && !widths.includes(intrinsic)) candidates.push(`${path} ${intrinsic}w`);
  return candidates.length > 0 ? candidates.join(", ") : null;
}

const maps = new WeakMap<(path: string) => string | null, AssetMap>();

function assetMapFor(readFile: (path: string) => string | null, path: string): AssetMap {
  let map = maps.get(readFile);
  if (!map) {
    map = parseAssetMap(readFile(path));
    maps.set(readFile, map);
  }
  return map;
}

function addAttributes(tag: string, additions: string): string {
  if (!additions) return tag;
  const closing = /(?<=[\s"'])\/>$|>$/.exec(tag)?.[0] ?? ">";
  const head = tag.slice(0, tag.length - closing.length).replace(/\s+$/, "");
  return `${head}${additions}${closing === "/>" ? " />" : ">"}`;
}

function attribute(name: string, value: string | number): string {
  return ` ${name}="${escapeHtml(String(value))}"`;
}

/** Adds to an `<img>` and never changes what the page already says, so alt text stays as written. */
export function enhanceImage(
  tag: string,
  position: number,
  pageUrl: string,
  settings: Settings,
  map: AssetMap,
  inPicture = false
): string {
  const attrs = attributesOf(tag);
  const src = (attrs.get("src") ?? "").trim();
  if (!src || src.startsWith("data:")) return tag;
  const moved = map.urls[src];
  const path = sitePathOf(src, pageUrl) ?? (moved ? sitePathOf(moved, pageUrl) : null);
  const known = path ? map.files[path] : undefined;
  let additions = "";

  const hasWidth = attrs.has("width");
  const hasHeight = attrs.has("height");
  if (known?.width && known.height) {
    if (!hasWidth && !hasHeight) {
      additions += attribute("width", known.width) + attribute("height", known.height);
    } else if (hasWidth && !hasHeight) {
      const width = Number.parseInt(attrs.get("width") ?? "", 10);
      if (width > 0)
        additions += attribute("height", Math.round((width * known.height) / known.width));
    } else if (hasHeight && !hasWidth) {
      const height = Number.parseInt(attrs.get("height") ?? "", 10);
      if (height > 0)
        additions += attribute("width", Math.round((height * known.width) / known.height));
    }
  }

  if (!attrs.has("srcset") && !inPicture) {
    const generated =
      providerSrcset(src, settings, known?.width) ??
      (path && resizable(path, known?.contentType)
        ? resizerSrcset(path, settings, known?.width)
        : null);
    if (generated) {
      additions += attribute("srcset", generated);
      if (!attrs.has("sizes")) additions += attribute("sizes", settings.sizes);
    }
  }

  if (!attrs.has("loading") && position >= settings.eager) {
    additions += attribute("loading", "lazy");
    if (!attrs.has("decoding")) additions += attribute("decoding", "async");
  }
  return addAttributes(tag, additions);
}

function srcsetProviders(tag: string): Provider[] {
  const srcset = attributesOf(tag).get("srcset");
  if (!srcset) return [];
  const groups = new Map<string, Array<{ param: string; width: number }>>();
  for (const part of srcset.split(",")) {
    const [raw, descriptor] = part.trim().split(/\s+/);
    const width = /^(\d+)w$/.exec(descriptor ?? "")?.[1];
    const url = raw ? absoluteUrl(raw) : null;
    if (!url || !width) continue;
    for (const [param, value] of url.searchParams) {
      if (value !== width) continue;
      const rest = new URL(url);
      rest.searchParams.delete(param);
      rest.searchParams.sort();
      const key = `${url.hostname.toLowerCase()}\n${param}\n${rest.toString()}`;
      const list = groups.get(key) ?? [];
      list.push({ param, width: Number(width) });
      groups.set(key, list);
    }
  }
  const out: Provider[] = [];
  for (const [key, list] of groups) {
    if (new Set(list.map((item) => item.width)).size < 2) continue;
    const [host = "", param = "w"] = key.split("\n");
    out.push({ host, param });
  }
  return out;
}

function mergeProviders(lists: Provider[][]): Provider[] {
  const seen = new Map<string, Provider>();
  for (const item of lists.flat()) seen.set(`${item.host}\n${item.param}`, item);
  return [...seen.values()].sort((a, b) => a.host.localeCompare(b.host));
}

export const imagesPlugin = registerPlugin({
  id: IMAGES_PLUGIN_ID,
  label: "Images",
  description:
    "Responsive srcset, width and height, and lazy loading for images, plus copying images from other hosts into the site.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Choose which hosts an import copies images from and how responsive sizes are made."
    },
    transform(html, page, { settings, readFile }) {
      const images = findImages(html);
      if (images.length === 0) return html;
      const value = settings as Settings;
      const map = assetMapFor(readFile, ASSET_MAP_PATH);
      let out = "";
      let at = 0;
      images.forEach((image, position) => {
        out += html.slice(at, image.start);
        out += enhanceImage(image.tag, position, page.url, value, map, image.inPicture);
        at = image.end;
      });
      return out + html.slice(at);
    },
    discover(page, ctx) {
      const images = findImages(page.html);
      if (images.length === 0) return null;
      const own = absoluteUrl(page.url ?? ctx.sourceUrl ?? "")?.hostname.toLowerCase();
      const providers: Provider[][] = [];
      const offsite = new Set<string>();
      for (const image of images) {
        providers.push(srcsetProviders(image.tag));
        const url = absoluteUrl(attributesOf(image.tag).get("src") ?? "");
        const host = url?.hostname.toLowerCase();
        if (host && own && host !== own) offsite.add(host);
      }
      const claim: DiscoverClaim = {
        confidence: 0.8,
        label: "images",
        config: { providers: mergeProviders(providers) },
        evidence: `${images.length} image${images.length === 1 ? "" : "s"} on ${page.path}${
          offsite.size > 0
            ? `, some on other hosts left as they are (${[...offsite].sort().join(", ")}). Add a host to Rehost hosts to copy it.`
            : "."
        }`
      };
      return claim;
    },
    importHints(claims: Claim[]) {
      const providers = mergeProviders(
        claims.map((claim) => (claim.config?.providers as Provider[] | undefined) ?? [])
      );
      return { enabled: true, settings: providers.length > 0 ? { providers } : {} };
    },
    skills: () => [
      {
        slug: "images",
        name: "Images",
        description: "How images are sized and loaded on this site.",
        body: [
          "# Images",
          "",
          "- Write a plain `<img src alt>`. Keep the alt text and any figcaption.",
          '- The build adds `srcset`, `sizes`, `width`, `height`, and `loading="lazy"` where it can. Do not write them by hand.',
          "- Files copied in by an import are listed in `.flagstage/assets.json` with their old addresses."
        ].join("\n")
      }
    ]
  }
});
