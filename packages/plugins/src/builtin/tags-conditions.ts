import { z } from "zod";

import type { PageFacts, HostRule } from "../types";
import {
  HOST_MESSAGE,
  HOST_PATTERN,
  PAGE_TYPES,
  PATH_MESSAGE,
  PATH_PATTERN,
  type PageType
} from "./tags-rules";

export const hostPattern = z.string().max(253).regex(HOST_PATTERN, HOST_MESSAGE);

const group = z
  .object({
    paths: z
      .array(z.string().max(300).regex(PATH_PATTERN, PATH_MESSAGE))
      .default([])
      .describe("Page paths, such as /pricing or /blog/*. * stands for any run of characters."),
    hosts: z
      .array(hostPattern)
      .default([])
      .describe("Host names, such as www.example.com or *.example.com."),
    pageTypes: z
      .array(z.enum(PAGE_TYPES))
      .default([])
      .describe(
        "home is the front page. article is a page with a date or a section. page is any other."
      ),
    collections: z
      .array(z.string().min(1).max(100))
      .default([])
      .describe("Section names, such as news.")
  })
  .default({});

/**
 * Where a tag runs. A tag runs on a page that matches every list in `include`
 * that has entries, where matching any entry of a list is enough, and that
 * matches no entry of any list in `exclude`. Empty conditions mean everywhere.
 */
export const conditionsSchema = z
  .object({
    include: group.describe("The tag runs only where all of these lists match."),
    exclude: group.describe("The tag never runs where any of these entries match.")
  })
  .default({});

export type Conditions = z.output<typeof conditionsSchema>;

export type PageInfo = { url: string; type: PageType; collection: string };

/** A URL path without its file ending, so `/blog/post.html` and `/blog/post` are one page and `/blog/` is `/blog`. */
export function normalizePath(path: string): string {
  const clean = path
    .replace(/(?:^|\/)index\.html?$/i, "/")
    .replace(/\.html?$/i, "")
    .replace(/\/+$/, "");
  return clean === "" ? "/" : clean;
}

/** Match `text` against a pattern where `*` stands for any run of characters. */
export function globMatch(pattern: string, text: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === text;
  const first = parts[0] ?? "";
  const last = parts[parts.length - 1] ?? "";
  if (!text.startsWith(first)) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  return text.length - last.length >= at && text.endsWith(last);
}

export function pageInfo(url: string, facts: PageFacts): PageInfo {
  const type: PageType =
    normalizePath(url) === "/" ? "home" : facts.date || facts.section ? "article" : "page";
  return { url: normalizePath(url), type, collection: facts.section.trim().toLowerCase() };
}

type Group = Conditions["include"];

function hits(entries: Group, page: PageInfo) {
  return [
    [entries.paths, entries.paths.some((pattern) => globMatch(normalizePath(pattern), page.url))],
    [entries.pageTypes, entries.pageTypes.includes(page.type)],
    [
      entries.collections,
      entries.collections.some((name) => name.trim().toLowerCase() === page.collection)
    ]
  ] as const;
}

/** Whether a page passes the conditions that the build can decide: its path, type, and collection. */
export function pageMatches(conditions: Conditions, page: PageInfo): boolean {
  const include = hits(conditions.include, page);
  if (include.some(([list, hit]) => list.length > 0 && !hit)) return false;
  return !hits(conditions.exclude, page).some(([list, hit]) => list.length > 0 && hit);
}

/** Whether the conditions depend on the page, so the page has to say whether the tag runs. */
export function hasPageConditions(conditions: Conditions): boolean {
  return [conditions.include, conditions.exclude].some(
    (entries) => entries.paths.length + entries.pageTypes.length + entries.collections.length > 0
  );
}

export function hasHostConditions(conditions: Conditions): boolean {
  return conditions.include.hosts.length + conditions.exclude.hosts.length > 0;
}

/** The host rule for the conditions, or null when they name no host. Only the browser can check it. */
export function hostRule(conditions: Conditions): HostRule | null {
  if (!hasHostConditions(conditions)) return null;
  return {
    ...(conditions.include.hosts.length > 0 ? { in: conditions.include.hosts } : {}),
    ...(conditions.exclude.hosts.length > 0 ? { out: conditions.exclude.hosts } : {})
  };
}
