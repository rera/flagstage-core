import { z } from "zod";

import { parsePluginsFile } from "../config";

export const SEO_PLUGIN_ID = "seo";

export const SCHEMA_TYPES = ["Article", "NewsArticle", "BlogPosting", "Event", "Person"] as const;
export type SchemaType = (typeof SCHEMA_TYPES)[number];

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/**
 * Site-level SEO settings. Every site has them: with no entry in
 * `.flagstage/plugins.json` the defaults apply, and `enabled: false` on the
 * `seo` entry turns the whole feature off. Settings written before SEO moved
 * into core keep their names and meaning.
 */
export const seoSettingsSchema = z.object({
  origin: z
    .string()
    .default("")
    .refine((value) => value === "" || /^https?:\/\/[^\s/?#]+$/i.test(value), {
      message: "Use an address like https://www.example.com, with no path."
    })
    .describe(
      "The address of the live site, such as https://www.example.com. This is the site's primary domain. Sitemaps, canonical links, and structured data use it."
    ),
  productionHosts: z
    .array(z.string())
    .default([])
    .refine((hosts) => hosts.every((host) => HOST.test(host)), {
      message: "Give each host on its own line, without https:// or a path."
    })
    .describe(
      "Hosts that search engines may index. The host of the live address is always one. Every other host sends noindex, so preview and staging hosts stay out of search. Until this or the live address is set, SEO cannot tell which host is the live one, so no host sends noindex."
    ),
  noindexOtherHosts: z
    .boolean()
    .default(true)
    .describe("Send X-Robots-Tag: noindex from every host that is not a production host."),
  metaTags: z
    .boolean()
    .default(true)
    .describe(
      "Fill in what a page leaves out: its title, a description, and Open Graph and Twitter card tags, from the page's own content. Tags a page has are never changed."
    ),
  canonical: z
    .boolean()
    .default(true)
    .describe("Add a canonical link to pages that do not have one. Needs the live address."),
  structuredData: z
    .boolean()
    .default(true)
    .describe("Add structured data (JSON-LD) to pages that do not have it for their type."),
  breadcrumbs: z
    .boolean()
    .default(true)
    .describe("Add a BreadcrumbList built from the page's address."),
  siteName: z
    .string()
    .default("")
    .describe(
      "Names the publisher in Article data, the site in Open Graph tags, and the publication in the news sitemap."
    ),
  defaultImage: z
    .string()
    .default("")
    .refine((value) => value === "" || /^(?:\/|https?:\/\/)\S+$/i.test(value), {
      message: "Use an address that starts with / or https://."
    })
    .describe(
      "Image shared when a page has none of its own, such as /img/share.jpg. Used for og:image and the Twitter card."
    ),
  preferDefaultImage: z
    .boolean()
    .default(false)
    .describe(
      "Share defaultImage on every page that has no og:image of its own, in place of the page's first content image. An import turns it on when it keeps the site's shared share image."
    ),
  twitterSite: z
    .string()
    .default("")
    .refine((value) => value === "" || /^@\w{1,15}$/.test(value), {
      message: "Use a handle like @example."
    })
    .describe("The site's Twitter handle, such as @example. Added as twitter:site."),
  schemas: z
    .array(
      z.object({
        match: z
          .string()
          .regex(/^\/\S*$/, "Start the address pattern with a slash.")
          .refine((value) => value.split("*").length <= 4, "Use at most three * in a pattern."),
        type: z.enum(SCHEMA_TYPES)
      })
    )
    .default([])
    .describe(
      'Which structured data a page gets, by address, such as { "match": "/events/*", "type": "Event" }. Without a match, an article page (og:type article) is an Article and a profile page is a Person.'
    ),
  groupBy: z
    .enum(["auto", "path", "section"])
    .default("auto")
    .describe(
      "auto writes one sitemap.xml and splits it into a sitemap index only when it passes 50,000 URLs. path and section always write an index with one sitemap per first part of the address, or per section."
    ),
  news: z
    .boolean()
    .default(true)
    .describe("Build a news sitemap of NewsArticle pages published in the last few days."),
  newsMaxAgeDays: z.number().int().min(1).max(30).default(2),
  disallow: z
    .array(z.string())
    .default([])
    .refine((paths) => paths.every((path) => /^\/\S*$/.test(path)), {
      message: "Start each path with a slash."
    })
    .describe("Paths robots.txt asks crawlers to skip. Leave empty to allow everything."),
  robots: z
    .array(z.string())
    .default([])
    .describe(
      "The lines of robots.txt, one per line. When set, they replace the generated file, and a Sitemap line is added if none is there. A robots.txt file in the site always wins."
    )
});

export type SeoSettings = z.output<typeof seoSettingsSchema>;

export class SeoSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeoSettingsError";
  }
}

/**
 * The settings SEO runs with for a site, from the text of
 * `.flagstage/plugins.json`. Null when the site turned SEO off.
 */
export function seoSettingsFrom(configText: string | null | undefined): SeoSettings | null {
  const entry = parsePluginsFile(configText).plugins[SEO_PLUGIN_ID];
  if (entry?.enabled === false) return null;
  const parsed = seoSettingsSchema.safeParse(entry?.settings ?? {});
  if (parsed.success) return parsed.data;
  const detail = parsed.error.issues
    .map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`)
    .join("; ");
  throw new SeoSettingsError(`SEO settings are not valid. ${detail}`);
}
