import { z } from "zod/v4";

/** Version of the JSON the Feeds plugin writes. Bump it when a field's meaning changes. */
export const FEEDS_FORMAT_VERSION = 1;

const link = z.strictObject({
  label: z.string().describe("The link text."),
  href: z.string().describe("A site path such as /news, or a full address.")
});

const navLeaf = z.strictObject({
  label: z.string(),
  href: z.string().optional()
});
const navMiddle = z.strictObject({ ...navLeaf.shape, children: z.array(navLeaf).optional() });
const navItem = z.strictObject({ ...navLeaf.shape, children: z.array(navMiddle).optional() });

const alert = z.strictObject({
  id: z.string().describe("Stable, so a front end can remember that a visitor dismissed it."),
  message: z.string(),
  level: z.enum(["info", "warning", "critical"]),
  href: z.string().optional(),
  startsAt: z
    .string()
    .optional()
    .describe("ISO 8601 UTC. The alert is shown from this time. Omit for no start."),
  endsAt: z
    .string()
    .optional()
    .describe("ISO 8601 UTC. The alert is shown until this time. Omit for no end.")
});

export const chromeFeed = z.strictObject({
  version: z.literal(FEEDS_FORMAT_VERSION),
  kind: z.literal("chrome"),
  navigation: z.array(navItem).describe("The site's main navigation, from the header include."),
  footer: z.strictObject({
    groups: z.array(
      z.strictObject({
        title: z.string().describe("Empty when the group has no heading."),
        links: z.array(link)
      })
    ),
    text: z.array(z.string()).describe("Lines of plain text, such as a copyright notice.")
  }),
  alerts: z
    .array(alert)
    .describe(
      "Every alert the site defines. Filter them by time when you render, see activeAlerts."
    )
});

const summary = {
  id: z.string(),
  url: z.string().describe("The page's public path."),
  title: z.string(),
  description: z.string(),
  date: z.string().describe("As the page declared it. Empty when it has none."),
  section: z.string(),
  tags: z.array(z.string()),
  image: z.string()
};

export const entryFeed = z.strictObject({
  version: z.literal(FEEDS_FORMAT_VERSION),
  kind: z.literal("entry"),
  type: z.string(),
  ...summary,
  path: z.string().describe("The page's file in the site, such as stories/01/index.html.")
});

export const listFeed = z.strictObject({
  version: z.literal(FEEDS_FORMAT_VERSION),
  kind: z.literal("list"),
  type: z.string(),
  page: z.number().int().min(1),
  pages: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(1),
  prev: z.string().nullable().describe("Address of the previous list page, or null."),
  next: z.string().nullable().describe("Address of the next list page, or null."),
  items: z.array(z.strictObject({ ...summary, feed: z.string().describe("Address of the entry.") }))
});

export const typesFeed = z.strictObject({
  version: z.literal(FEEDS_FORMAT_VERSION),
  kind: z.literal("types"),
  types: z.array(
    z.strictObject({
      type: z.string(),
      count: z.number().int().min(1),
      pages: z.number().int().min(1),
      list: z.string().describe("Address of the first list page.")
    })
  )
});

export type ChromeFeed = z.infer<typeof chromeFeed>;
export type EntryFeed = z.infer<typeof entryFeed>;
export type ListFeed = z.infer<typeof listFeed>;
export type TypesFeed = z.infer<typeof typesFeed>;
export type NavItem = z.infer<typeof navItem>;
export type FeedAlert = z.infer<typeof alert>;

export const FEED_SCHEMA_NAMES = ["chrome", "entry", "list", "types"] as const;
export type FeedSchemaName = (typeof FEED_SCHEMA_NAMES)[number];

const SOURCES = { chrome: chromeFeed, entry: entryFeed, list: listFeed, types: typesFeed };

/** The JSON Schema (draft 2020-12) for one feed. The build also writes each under `_content/schema/`. */
export function feedJsonSchema(name: FeedSchemaName): Record<string, unknown> {
  return {
    ...z.toJSONSchema(SOURCES[name], { io: "output" }),
    $id: `${name}.schema.json`,
    title: `Flagstage ${name} feed, version ${FEEDS_FORMAT_VERSION}`
  };
}

/**
 * The alerts that apply at `now`. A feed lists every alert with its window,
 * and the front end picks the ones to show, so the answer is right whenever
 * the feed is read and not only when the site was built.
 */
export function activeAlerts(
  feed: Pick<ChromeFeed, "alerts">,
  now: Date = new Date()
): FeedAlert[] {
  const time = now.getTime();
  return feed.alerts.filter((item) => {
    if (item.startsAt && Date.parse(item.startsAt) > time) return false;
    if (item.endsAt && Date.parse(item.endsAt) <= time) return false;
    return true;
  });
}
