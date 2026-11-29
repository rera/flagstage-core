import { z } from "zod/v4";

/** Version of the JSON the Feeds plugin writes. Bump it when a field's meaning changes. */
export const FEEDS_FORMAT_VERSION = 1;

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

export type EntryFeed = z.infer<typeof entryFeed>;
export type ListFeed = z.infer<typeof listFeed>;
export type TypesFeed = z.infer<typeof typesFeed>;

export const FEED_SCHEMA_NAMES = ["entry", "list", "types"] as const;
export type FeedSchemaName = (typeof FEED_SCHEMA_NAMES)[number];

const SOURCES = { entry: entryFeed, list: listFeed, types: typesFeed };

/** The JSON Schema (draft 2020-12) for one feed. The build also writes each under `_content/schema/`. */
export function feedJsonSchema(name: FeedSchemaName): Record<string, unknown> {
  return {
    ...z.toJSONSchema(SOURCES[name], { io: "output" }),
    $id: `${name}.schema.json`,
    title: `Flagstage ${name} feed, version ${FEEDS_FORMAT_VERSION}`
  };
}
