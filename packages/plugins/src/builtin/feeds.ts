import { z } from "zod";

import { registerPlugin } from "../registry";
import type { GeneratedFile, PageFacts } from "../types";
import { footerFrom, isSafeHref, navigationFrom, resolveIncludes } from "./feeds-chrome";
import {
  FEEDS_FORMAT_VERSION,
  FEED_SCHEMA_NAMES,
  feedJsonSchema,
  type ChromeFeed,
  type EntryFeed,
  type ListFeed,
  type TypesFeed
} from "./feeds-schema";

export const FEEDS_PLUGIN_ID = "feeds";

/** Every feed lives under this directory, so the host can give the whole tree one cache rule. */
export const FEEDS_ROOT = "_content";

const RESERVED_TYPES = new Set(["chrome", "index", "schema"]);

const instant = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "Use a date such as 2026-07-01T09:00:00Z.");

const includePath = z.string().refine((value) => {
  if (value === "") return true;
  const path = value.replace(/^\/+/, "");
  const parts = path.split("/");
  return (
    path.startsWith("_inc/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
}, "Use a file under _inc/, or leave this empty.");

const alertSchema = z
  .object({
    id: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Use letters, digits, dashes, and underscores."),
    message: z.string().min(1).max(500),
    level: z.enum(["info", "warning", "critical"]).default("info"),
    href: z
      .string()
      .max(2000)
      .refine(isSafeHref, "Use a site path or a safe full address.")
      .optional(),
    startsAt: instant.optional(),
    endsAt: instant.optional()
  })
  .refine(
    (alert) =>
      !alert.startsAt || !alert.endsAt || Date.parse(alert.startsAt) < Date.parse(alert.endsAt),
    "An alert must start before it ends."
  );

const settingsSchema = z.object({
  header: includePath
    .default("_inc/header.html")
    .describe(
      "The include that holds the site navigation. Its first nav element becomes the menu."
    ),
  footer: includePath
    .default("_inc/footer.html")
    .describe("The include that holds the footer links and text."),
  alerts: z
    .array(alertSchema)
    .refine(
      (alerts) => new Set(alerts.map((alert) => alert.id)).size === alerts.length,
      "Each alert ID must be unique."
    )
    .default([])
    .describe(
      "Site-wide notices. Each has an id, a message, a level, and an optional link and time window."
    ),
  types: z
    .array(z.string())
    .default([])
    .describe("Content types to publish, one per line. Leave empty to publish every type."),
  typeFrom: z
    .enum(["path", "section"])
    .default("path")
    .describe(
      "path: a page's type is its first folder. section: it is the page's section, and the first folder when it has none."
    ),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("Entries in one page of a type's list.")
});

type Settings = z.output<typeof settingsSchema>;

function slugType(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const type = slug === "" ? "pages" : slug;
  return RESERVED_TYPES.has(type) ? `${type}-content` : type;
}

function slugSegment(value: string): string {
  const slug = value.replace(/[^A-Za-z0-9._~-]+/g, "-").replace(/^-+|-+$/g, "");
  return /^\.*$/.test(slug) ? "" : slug;
}

/** Where a page sits in the feeds: its type and its id within that type. */
export function entryAddress(
  page: Pick<PageFacts, "path" | "section">,
  typeFrom: "path" | "section"
): { type: string; id: string } {
  const parts = page.path.split("/");
  const file = (parts.pop() ?? "").replace(/\.html?$/i, "");
  const folders = parts;
  const fromSection = typeFrom === "section" ? page.section.trim() : "";
  const type = slugType(fromSection || folders[0] || "");
  const rest = fromSection || folders.length === 0 ? folders : folders.slice(1);
  const segments = [...rest, ...(file === "index" && rest.length > 0 ? [] : [file])]
    .map(slugSegment)
    .filter((segment) => segment !== "");
  return { type, id: segments.length > 0 ? segments.join("/") : "index" };
}

function time(date: string): number {
  const parsed = Date.parse(date);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function newestFirst(a: PageFacts, b: PageFacts): number {
  const diff = time(b.date) - time(a.date);
  if (diff !== 0 && !Number.isNaN(diff)) return diff;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

const entryUrl = (type: string, id: string) => `/${FEEDS_ROOT}/${type}/${id}.json`;
const listFile = (type: string, page: number) =>
  page === 1 ? `${FEEDS_ROOT}/${type}.json` : `${FEEDS_ROOT}/${type}.page-${page}.json`;

function json(path: string, body: unknown): GeneratedFile {
  return { path, body: `${JSON.stringify(body)}\n`, contentType: "application/json" };
}

function alertsFrom(settings: Settings): ChromeFeed["alerts"] {
  return settings.alerts.map((alert) => ({
    id: alert.id,
    message: alert.message,
    level: alert.level,
    ...(alert.href ? { href: alert.href } : {}),
    ...(alert.startsAt ? { startsAt: new Date(alert.startsAt).toISOString() } : {}),
    ...(alert.endsAt ? { endsAt: new Date(alert.endsAt).toISOString() } : {})
  }));
}

/** `chrome.json`: the navigation and footer from the site's includes, and its alerts. */
export function buildChrome(
  settings: Settings,
  readFile: (path: string) => string | null
): ChromeFeed {
  const include = (path: string) => {
    if (path.trim() === "") return "";
    const text = readFile(path.replace(/^\/+/, ""));
    return text === null ? "" : resolveIncludes(text, readFile);
  };
  return {
    version: FEEDS_FORMAT_VERSION,
    kind: "chrome",
    navigation: navigationFrom(include(settings.header)),
    footer: footerFrom(include(settings.footer)),
    alerts: alertsFrom(settings)
  };
}

/** Per-type entry and list feeds, and the index of types. */
export function buildContentFeeds(
  settings: Settings,
  pages: readonly PageFacts[]
): GeneratedFile[] {
  const wanted = new Set(settings.types.map(slugType));
  const byType = new Map<string, Array<{ id: string; page: PageFacts }>>();
  const taken = new Map<string, string>();
  for (const page of pages) {
    const { type, id } = entryAddress(page, settings.typeFrom);
    if (wanted.size > 0 && !wanted.has(type)) continue;
    const address = entryUrl(type, id);
    const clash = taken.get(address);
    if (clash) {
      throw new Error(`${clash} and ${page.path} both become ${address}. Rename one of them.`);
    }
    taken.set(address, page.path);
    const list = byType.get(type) ?? [];
    list.push({ id, page });
    byType.set(type, list);
  }

  const summary = (id: string, page: PageFacts) => ({
    id,
    url: page.url,
    title: page.title,
    description: page.description,
    date: page.date,
    section: page.section,
    tags: page.tags,
    image: page.image
  });

  const files: GeneratedFile[] = [];
  const types: TypesFeed["types"] = [];
  for (const type of [...byType.keys()].sort()) {
    const entries = (byType.get(type) ?? []).sort((a, b) => newestFirst(a.page, b.page));
    for (const { id, page } of entries) {
      const feed: EntryFeed = {
        version: FEEDS_FORMAT_VERSION,
        kind: "entry",
        type,
        ...summary(id, page),
        path: page.path
      };
      files.push(json(`${FEEDS_ROOT}/${type}/${id}.json`, feed));
    }
    const pageCount = Math.ceil(entries.length / settings.pageSize);
    for (let number = 1; number <= pageCount; number += 1) {
      const slice = entries.slice((number - 1) * settings.pageSize, number * settings.pageSize);
      const feed: ListFeed = {
        version: FEEDS_FORMAT_VERSION,
        kind: "list",
        type,
        page: number,
        pages: pageCount,
        pageSize: settings.pageSize,
        total: entries.length,
        prev: number > 1 ? `/${listFile(type, number - 1)}` : null,
        next: number < pageCount ? `/${listFile(type, number + 1)}` : null,
        items: slice.map(({ id, page }) => ({
          ...summary(id, page),
          feed: entryUrl(type, id)
        }))
      };
      files.push(json(listFile(type, number), feed));
    }
    types.push({
      type,
      count: entries.length,
      pages: pageCount,
      list: `/${listFile(type, 1)}`
    });
  }
  const index: TypesFeed = { version: FEEDS_FORMAT_VERSION, kind: "types", types };
  files.push(json(`${FEEDS_ROOT}/index.json`, index));
  return files;
}

/**
 * Headless JSON for a front end that keeps rendering some routes: the site's
 * navigation, footer, and alerts as `chrome.json`, and every page as a feed
 * under `_content/`. Everything is built from the snapshot being built, so the
 * live host serves only published content.
 */
export const feedsPlugin = registerPlugin({
  id: FEEDS_PLUGIN_ID,
  label: "Feeds",
  description:
    "JSON for an outside front end: navigation, footer, alerts, and a feed for each content type.",
  version: "1",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Publishes chrome.json and a JSON feed per content type for an outside front end to read."
    },
    generate({ index, settings, readFile }) {
      return [
        json(`${FEEDS_ROOT}/chrome.json`, buildChrome(settings, readFile)),
        ...buildContentFeeds(settings, index.pages),
        ...FEED_SCHEMA_NAMES.map((name) =>
          json(`${FEEDS_ROOT}/schema/${name}.schema.json`, feedJsonSchema(name))
        )
      ];
    }
  }
});
