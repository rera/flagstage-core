import { imageSettingsSchema, IMAGES_PLUGIN_ID, type ImageProvider } from "../images/settings";
import { readAttributes } from "../facts";
import { registerPlugin } from "../registry";
import type { Claim, DiscoverClaim } from "../types";

export { IMAGES_PLUGIN_ID };

type Provider = ImageProvider;

const IMG = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const SKIPPED =
  /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<template\b[\s\S]*?<\/template\s*>|<textarea\b[\s\S]*?<\/textarea\s*>/gi;

function findImages(html: string): Array<{ tag: string }> {
  if (!/<img\b/i.test(html)) return [];
  const skipped: Array<[number, number]> = [];
  for (const match of html.matchAll(SKIPPED)) {
    skipped.push([match.index, match.index + match[0].length]);
  }
  const found: Array<{ tag: string }> = [];
  for (const match of html.matchAll(IMG)) {
    if (skipped.some(([from, to]) => match.index >= from && match.index < to)) continue;
    found.push({ tag: match[0] });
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

/**
 * The Images plugin is the site's way to set the core image pipeline: which
 * hosts an import copies from, breakpoints, quality, and formats. The
 * pipeline itself runs for every site whether or not this entry exists, and
 * `enabled: false` turns it off.
 */
export const imagesPlugin = registerPlugin({
  id: IMAGES_PLUGIN_ID,
  label: "Images",
  description:
    "Responsive sizes in modern formats, width and height, and lazy loading for every image, plus copying images from other hosts into the site.",
  settings: imageSettingsSchema,
  defaultEnabled: true,
  hooks: {
    adminPage: {
      description:
        "Choose which hosts an import copies images from, the sizes and quality of the copies made at publish, and how images load."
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
            ? `, some still on other hosts, which an import could not copy or was told to skip (${[...offsite].sort().join(", ")}).`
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
          '- Publish adds `srcset`, `sizes`, `width`, `height`, `loading="lazy"`, and AVIF and WebP copies inside a `<picture>`. Do not write them by hand, and do not move an `<img>` into a `<picture>` to get them.',
          '- Add `data-flagstage-image="off"` to an `<img>` or `<picture>` that must stay exactly as written.',
          "- Files copied in by an import are listed in `.flagstage/assets.json` with their old addresses."
        ].join("\n")
      }
    ]
  }
});
