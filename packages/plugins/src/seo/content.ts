import { readAttributes } from "../facts";
import { plainText, textOf } from "./html";

export const MAX_DESCRIPTION = 155;

const NOISE =
  /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<template\b[\s\S]*?<\/template\s*>|<noscript\b[\s\S]*?<\/noscript\s*>|<svg\b[\s\S]*?<\/svg\s*>|<textarea\b[\s\S]*?<\/textarea\s*>/gi;
const CHROME = /<(header|nav|footer|aside)\b[\s\S]*?<\/\1\s*>/gi;

/**
 * The part of the page that says what it is about: what follows `</head>`,
 * narrowed to `<main>` or the first `<article>` when there is one, without
 * scripts and without header, navigation, footer, and aside blocks.
 */
export function contentRegion(html: string): string {
  const head = /<\/head\s*>/i.exec(html);
  const rest = html.slice(head ? head.index + head[0].length : 0).replace(NOISE, " ");
  const main =
    /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(rest) ??
    /<article\b[\s\S]*?<\/article\s*>/i.exec(rest);
  const region = main ? (main[1] ?? main[0]) : rest;
  return region.replace(CHROME, " ");
}

export function firstHeading(region: string): string {
  return textOf(region, /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i);
}

/** Cut at a word boundary, and mark the cut. */
export function clip(text: string, limit = MAX_DESCRIPTION): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/, "")}\u2026`;
}

/**
 * A summary taken from the first real paragraph: one with a sentence's worth
 * of text, so a byline or a caption is passed over. Empty when the page has none.
 */
export function firstSummary(region: string): string {
  let short = "";
  let seen = 0;
  for (const match of region.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)) {
    const text = plainText(match[1] ?? "");
    seen += 1;
    if (text.includes("{{")) continue;
    if (text.length >= 40) return clip(text);
    if (!short && text.length >= 20) short = text;
    if (seen >= 8) break;
  }
  return clip(short);
}

/** The first image that is part of the page's content. */
export function firstImageSource(region: string): string {
  for (const tag of region.matchAll(/<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    const attrs = readAttributes(tag[0].replace(/^<img\b/i, "").replace(/>$/, ""));
    const src = (attrs.get("src") ?? "").trim();
    if (src !== "" && !/^data:/i.test(src)) return src;
  }
  return "";
}

/** `news/story-one.html` as "Story One". */
export function titleFromPath(url: string): string {
  const segments = url
    .split("/")
    .filter(Boolean)
    .filter((part, at, all) => !(at === all.length - 1 && /^index\.html?$/i.test(part)));
  const last = segments.at(-1);
  if (!last) return "";
  let text = last;
  try {
    text = decodeURIComponent(last);
  } catch {
    text = last;
  }
  return text
    .replace(/\.html?$/i, "")
    .replace(/[-_+]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}
