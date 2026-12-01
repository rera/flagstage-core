import { z } from "zod";

import { findRanges } from "../discover";
import { decodeEntities, detached, escapeHtml, readAttributes } from "../facts";
import { registerPlugin } from "../registry";
import type { Claim, ClientModule, GeneratedFile, PageFacts } from "../types";
import {
  ALGOLIA_ENDPOINT_ERROR,
  RECORDS_PATH,
  algoliaEndpoint,
  publishAlgoliaRecords,
  type SearchRecord
} from "./search-algolia";
import { SEARCH_MODULE } from "./search-client";

export const SEARCH_PLUGIN_ID = "search";

export const NATIVE_INDEX_PATH = "_flagstage/search/index.json";

const FACTS = [
  "title",
  "description",
  "url",
  "path",
  "date",
  "section",
  "tags",
  "image",
  "text"
] as const;
type Fact = (typeof FACTS)[number];

const DEFAULT_MAPPING: Record<string, Fact> = {
  title: "title",
  url: "url",
  description: "description",
  section: "section",
  tags: "tags",
  date: "date",
  image: "image",
  text: "text"
};

const APP_ID = /^[A-Za-z0-9]{4,32}$/;
const INDEX_NAME = /^[\w.-]{1,100}$/;
const KEY = /^[A-Za-z0-9+/=_-]{8,512}$/;

const optional = (pattern: RegExp, message: string) =>
  z
    .string()
    .refine((value) => value === "" || pattern.test(value), message)
    .default("");

const settingsSchema = z
  .object({
    provider: z
      .enum(["native", "algolia"])
      .default("native")
      .describe(
        "Where the search index lives. Native is a file built with the site and needs no account. Algolia is a hosted search service."
      ),
    placeholder: z.string().max(80).default("Search").describe("Text in the empty search box."),
    maxResults: z.number().int().min(1).max(50).default(10).describe("Most results shown."),
    textLength: z
      .number()
      .int()
      .min(0)
      .max(8000)
      .default(1000)
      .describe(
        "How many characters of each page's text go into the index. 0 leaves the text out."
      ),
    algoliaAppId: optional(APP_ID, "Use the application ID from the Algolia dashboard."),
    algoliaIndex: optional(
      INDEX_NAME,
      "An index name is letters, digits, dots, dashes, and underscores."
    ),
    algoliaSearchKey: optional(
      KEY,
      "Use a search-only API key. It is sent to every visitor's browser."
    ).describe(
      "A search-only API key. Visitors' browsers receive it, so never put the admin key here."
    ),
    recordMapping: z
      .record(z.string().regex(/^(?!objectID$)[A-Za-z][A-Za-z0-9_]{0,39}$/), z.enum(FACTS))
      .default(DEFAULT_MAPPING)
      .describe(
        'Which page fact fills each Algolia attribute, as JSON. Facts: title, description, url, path, date, section, tags, image, text. The search box shows the attributes named "title", "url", and "description".'
      ),
    dryRun: z
      .boolean()
      .default(false)
      .describe("On publish, log the records that would be sent to Algolia and send nothing."),
    algoliaEndpoint: z
      .string()
      .default("")
      .describe(
        "An operator-approved Algolia-compatible origin. Usually empty for Algolia's own API."
      )
  })
  .superRefine((value, ctx) => {
    if (value.algoliaEndpoint && !algoliaEndpoint(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["algoliaEndpoint"],
        message: ALGOLIA_ENDPOINT_ERROR
      });
    }
  });

type Settings = z.output<typeof settingsSchema>;

const DIRECTIVE = /<!--#search\s*-->/g;

function widget(settings: Settings): string {
  const placeholder = escapeHtml(settings.placeholder);
  return `<div class="fs-search" data-fs-search><form class="fs-search-form" role="search" method="get" action=""><input type="search" name="q" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off"><button type="submit">Search</button></form><div class="fs-search-results" aria-live="polite"></div><noscript><p>Search needs JavaScript.</p></noscript></div>`;
}

const DROP =
  /<(script|style|noscript|template|svg|nav|header|footer|aside|form|iframe)\b[\s\S]*?<\/\1\s*>/gi;

/** The readable text of a page: its `main` area when it has one, minus navigation and scripts. */
export function pageText(html: string, limit: number): string {
  if (limit <= 0) return "";
  const main = /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(html)?.[1];
  const body = /<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(html)?.[1];
  const scope = (main ?? body ?? html).replace(/<!--[\s\S]*?-->/g, " ").replace(DROP, " ");
  const text = decodeEntities(scope.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= limit) return detached(text);
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return detached((space > limit * 0.6 ? cut.slice(0, space) : cut).trim());
}

function noindex(html: string): boolean {
  for (const tag of html.matchAll(/<meta\b([^>]*?)\/?>/gi)) {
    const attrs = readAttributes(tag[1] ?? "");
    if (
      attrs.get("name")?.toLowerCase() === "robots" &&
      /noindex/i.test(attrs.get("content") ?? "")
    ) {
      return true;
    }
  }
  return false;
}

type SearchFacts = { text?: string; noindex?: boolean };

function indexable(page: PageFacts): boolean {
  const facts = page.fields[SEARCH_PLUGIN_ID] as SearchFacts | undefined;
  if (facts?.noindex) return false;
  return page.path !== "404.html" && !page.path.endsWith("/404.html");
}

function fact(page: PageFacts, name: Fact): string | string[] {
  if (name === "tags") return page.tags;
  if (name === "text")
    return (page.fields[SEARCH_PLUGIN_ID] as SearchFacts | undefined)?.text ?? "";
  return page[name];
}

function empty(value: string | string[]): boolean {
  return Array.isArray(value) ? value.length === 0 : value === "";
}

function records(pages: readonly PageFacts[], mapping: Record<string, Fact>): SearchRecord[] {
  return pages.filter(indexable).map((page) => {
    const record: SearchRecord = { objectID: page.url };
    for (const [attribute, name] of Object.entries(mapping).sort(([a], [b]) => (a < b ? -1 : 1))) {
      const value = fact(page, name);
      if (!empty(value)) record[attribute] = value;
    }
    return record;
  });
}

function nativeIndex(pages: readonly PageFacts[]): string {
  return JSON.stringify({
    v: 1,
    pages: pages.filter(indexable).map((page) => ({
      u: page.url,
      t: page.title,
      d: page.description,
      s: page.section,
      g: page.tags,
      x: fact(page, "text")
    }))
  });
}

function attributeFor(mapping: Record<string, Fact>, name: Fact): string {
  return Object.entries(mapping).find(([, value]) => value === name)?.[0] ?? "";
}

const FORM = /<form\b[^>]*>[\s\S]*?<\/form\s*>/gi;
const IGNORED_INPUT = new Set(["hidden", "submit", "button", "image", "reset"]);
const SEARCH_NAME = /^(q|s|search|query|keyword|keywords|term|terms|searchterm)$/i;

function sameSite(action: string, sourceUrl: string | undefined): boolean {
  if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(action)) return true;
  if (!sourceUrl) return false;
  try {
    const host = new URL(action, sourceUrl).hostname.toLowerCase().replace(/^www\./, "");
    const base = new URL(sourceUrl).hostname.toLowerCase().replace(/^www\./, "");
    return host === base || host.endsWith(`.${base}`) || base.endsWith(`.${host}`);
  } catch {
    return false;
  }
}

type FoundForm = { confidence: number; placeholder: string };

function searchForm(markup: string, sourceUrl: string | undefined): FoundForm | null {
  const tag = /^<form\b([^>]*)>/i.exec(markup)?.[1] ?? "";
  const form = readAttributes(tag);
  const action = (form.get("action") ?? "").trim();
  if (/\/f\/[0-9a-f-]{8,}\//.test(action)) return null;
  if (!sameSite(action, sourceUrl)) return null;
  const fields: Array<{ name: string; type: string; placeholder: string }> = [];
  for (const match of markup.matchAll(/<(input|textarea|select)\b([^>]*)>/gi)) {
    const attrs = readAttributes(match[2] ?? "");
    const type =
      match[1]?.toLowerCase() === "input" ? (attrs.get("type") ?? "text").toLowerCase() : "other";
    if (IGNORED_INPUT.has(type)) continue;
    fields.push({
      name: attrs.get("name") ?? "",
      type,
      placeholder: attrs.get("placeholder") ?? ""
    });
  }
  if (fields.some((field) => !["text", "search"].includes(field.type))) return null;
  const only = fields.length === 1 ? fields[0] : undefined;
  const placeholder = fields.find((field) => field.placeholder)?.placeholder ?? "";
  if (form.get("role")?.toLowerCase() === "search") return { confidence: 0.95, placeholder };
  if (/(?:^|[/?&#=._-])search(?:[/?&#=._-]|$)/i.test(action))
    return { confidence: 0.9, placeholder };
  if (only?.type === "search") return { confidence: 0.9, placeholder };
  if (only && SEARCH_NAME.test(only.name)) return { confidence: 0.7, placeholder };
  return null;
}

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

type AlgoliaFound = { appId: string; index: string };

/** Algolia's own scripts, or a script that names an app and an index. */
function algoliaOn(html: string): AlgoliaFound | null {
  let seen = false;
  let appId = "";
  let index = "";
  for (const script of html.matchAll(SCRIPT)) {
    const src = readAttributes(script[1] ?? "").get("src") ?? "";
    const code = script[2] ?? "";
    if (/algolia|instantsearch|docsearch/i.test(src)) seen = true;
    if (!/algolia|instantsearch|docsearch/i.test(code)) continue;
    seen = true;
    appId ||=
      /algoliasearch\(\s*["']([A-Za-z0-9]{4,32})["']/.exec(code)?.[1] ??
      /\bappId\s*:\s*["']([A-Za-z0-9]{4,32})["']/.exec(code)?.[1] ??
      /\b([A-Za-z0-9]{4,32})-dsn\.algolia(?:net)?\.(?:net|com)/.exec(code)?.[1] ??
      "";
    index ||=
      /(?:indexName|index_name)\s*[:=]\s*["']([\w.-]{1,100})["']/.exec(code)?.[1] ??
      /initIndex\(\s*["']([\w.-]{1,100})["']/.exec(code)?.[1] ??
      "";
  }
  return seen ? { appId, index } : null;
}

export const searchPlugin = registerPlugin({
  id: SEARCH_PLUGIN_ID,
  label: "Search",
  description:
    "A search box for the site, from an index built at publish time. Algolia is available as a hosted option.",
  version: "1",
  settings: settingsSchema,
  secrets: {
    admin_key: {
      description:
        "Algolia admin API key, or a key that can add and delete records in the index. Used on the server when you publish. It is never sent to a browser or written to a log.",
      required: false
    }
  },
  hooks: {
    adminPage: {
      description:
        "Add a search box, and choose whether the index is built into the site or kept in Algolia."
    },
    index(page, { settings }) {
      const value = settings as Settings;
      return { text: pageText(page.html, value.textLength), noindex: noindex(page.html) };
    },
    generate({ index, settings }): GeneratedFile[] {
      const value = settings as Settings;
      if (value.provider === "algolia") {
        return [
          {
            path: RECORDS_PATH,
            body: JSON.stringify({ v: 1, records: records(index.pages, value.recordMapping) }),
            contentType: "application/json"
          }
        ];
      }
      return [
        { path: NATIVE_INDEX_PATH, body: nativeIndex(index.pages), contentType: "application/json" }
      ];
    },
    transform(html, _page, { settings }) {
      if (!html.includes("<!--#search")) return html;
      return html.replace(DIRECTIVE, () => widget(settings as Settings));
    },
    client({ settings }): ClientModule[] {
      const value = settings as Settings;
      const common = {
        provider: value.provider,
        maxResults: value.maxResults,
        indexUrl: `/${NATIVE_INDEX_PATH}`
      };
      if (value.provider === "algolia") {
        if (!value.algoliaAppId || !value.algoliaIndex || !value.algoliaSearchKey) return [];
        const endpoint = algoliaEndpoint(value);
        if (!endpoint) return [];
        const mapping = value.recordMapping;
        return [
          {
            id: "box",
            source: SEARCH_MODULE,
            consent: "necessary",
            config: {
              ...common,
              algolia: {
                appId: value.algoliaAppId,
                index: value.algoliaIndex,
                key: value.algoliaSearchKey,
                endpoint:
                  value.algoliaEndpoint === ""
                    ? `https://${value.algoliaAppId}-dsn.algolia.net`
                    : endpoint,
                fields: {
                  title: attributeFor(mapping, "title") || "title",
                  url: attributeFor(mapping, "url") || "objectID",
                  description: attributeFor(mapping, "description") || "description"
                }
              }
            }
          }
        ];
      }
      return [{ id: "box", source: SEARCH_MODULE, consent: "necessary", config: common }];
    },
    async publish(ctx) {
      const value = ctx.settings as Settings;
      if (value.provider !== "algolia") return;
      return publishAlgoliaRecords({ ...ctx, settings: value });
    },
    discover(page, ctx) {
      const claims = [];
      for (const { region, match } of findRanges(page.html, FORM)) {
        const found = searchForm(match[0], ctx.sourceUrl);
        if (!found) continue;
        claims.push({
          confidence: found.confidence,
          region,
          label: "search-form",
          replacement: "<!--#search -->",
          config: found.placeholder ? { placeholder: found.placeholder.slice(0, 80) } : {},
          evidence: `A search form on ${page.path} became the Search plugin's box.`
        });
      }
      const algolia = algoliaOn(page.html);
      if (algolia) {
        claims.push({
          confidence: 0.8,
          region: null,
          label: "algolia",
          config: {
            ...(algolia.appId ? { algoliaAppId: algolia.appId } : {}),
            ...(algolia.index ? { algoliaIndex: algolia.index } : {})
          },
          evidence: algolia.appId
            ? `Algolia app ${algolia.appId}${algolia.index ? `, index ${algolia.index},` : ""} found on ${page.path}.`
            : `An Algolia script found on ${page.path}.`
        });
      }
      return claims;
    },
    importHints(claims: Claim[]) {
      const settings: Record<string, unknown> = {};
      for (const claim of claims) {
        for (const [key, value] of Object.entries(claim.config ?? {})) {
          if (!(key in settings)) settings[key] = value;
        }
      }
      return { enabled: claims.some((claim) => claim.label === "search-form"), settings };
    },
    skills: () => [
      {
        slug: "search",
        name: "Search",
        description: "How search works on this site.",
        body: [
          "# Search",
          "",
          "- To add a search box, write `<!--#search -->` where it should appear. Do not write a search form of your own. The build replaces the line with the box and the results list.",
          '- The index is built when the site is published. A page with `<meta name="robots" content="noindex">` is left out.',
          "- Native search keeps the index in the site's files. Algolia keeps it in an Algolia index that is updated when the site goes live. Changing the provider, the keys, or the index is a setting of the Search plugin."
        ].join("\n")
      }
    ]
  }
});
