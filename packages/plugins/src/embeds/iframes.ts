import { readAttributes } from "../facts";

import { embedDirective } from "./directive";
import { embedForPlayer, isGenericTitle, type EmbedProvider } from "./providers";
import { providerAllowed, type EmbedSettings } from "./settings";

const IFRAME = /<iframe\b[^>]*?(?:\/>|>[\s\S]*?<\/iframe\s*>)/gi;
const SKIPPED =
  /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<template\b[\s\S]*?<\/template\s*>|<textarea\b[\s\S]*?<\/textarea\s*>|<noscript\b[\s\S]*?<\/noscript\s*>/gi;

export type FoundEmbed = {
  /** Where the iframe is in the HTML. */
  start: number;
  end: number;
  provider: EmbedProvider;
  /** The page address the iframe's player stands for. */
  url: string;
  /** The iframe's title, or empty when it is only a generic name for the player. */
  title: string;
};

/**
 * The iframes in a page that are a known service's player. An iframe in a
 * comment, script, template, or noscript is not on the page, and one from a
 * host or in a shape the service does not use is not recognized.
 */
export function findEmbedIframes(html: string): FoundEmbed[] {
  if (!/<iframe\b/i.test(html)) return [];
  const skipped: Array<[number, number]> = [];
  for (const match of html.matchAll(SKIPPED)) {
    skipped.push([match.index, match.index + match[0].length]);
  }
  const found: FoundEmbed[] = [];
  for (const match of html.matchAll(IFRAME)) {
    if (skipped.some(([from, to]) => match.index >= from && match.index < to)) continue;
    const attrs = readAttributes(/^<iframe\b([^>]*)/i.exec(match[0])?.[1] ?? "");
    const known = embedForPlayer(attrs.get("src") ?? attrs.get("data-src") ?? "");
    if (!known) continue;
    const title = (attrs.get("title") ?? "").trim();
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      provider: known.provider,
      url: known.url,
      title: isGenericTitle(title, known.provider) ? "" : title
    });
  }
  return found;
}

/**
 * Turn each known service's iframe into the embed directive, so the site
 * embeds it through core. A service the site's Embeds settings do not allow is
 * left as the iframe it was. Running it again changes nothing.
 */
export function convertEmbedIframes(html: string, settings: EmbedSettings): string {
  const found = findEmbedIframes(html).filter((item) =>
    providerAllowed(settings, item.provider.id, new URL(item.url).hostname)
  );
  if (found.length === 0) return html;
  let out = html;
  for (const item of found.reverse()) {
    out = `${out.slice(0, item.start)}${embedDirective(item.url, item.title)}${out.slice(item.end)}`;
  }
  return out;
}
