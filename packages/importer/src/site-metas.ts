import { isUtf8 } from "node:buffer";

import {
  PLUGINS_PATH,
  SEO_PLUGIN_ID,
  emptyPluginsFile,
  headReadEnd,
  parsePluginsFile,
  readAttributes,
  serializePluginsFile,
  type PluginEntry
} from "@flagstage/plugins";

import { cutRange } from "./spans";
import type { CapturedFile, ImportResult } from "./types";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PRIVATE = new Set(["_inc", "_templates", ".flagstage"]);
const META = /<meta\b((?:"[^"]*"|'[^']*'|[^'">])*?)\/?>/gi;

type Mapping = {
  key: string;
  setting: "siteName" | "twitterSite" | "defaultImage";
  label: string;
  valid(value: string): boolean;
};

/** Site-level facts that SEO settings hold once, in place of a tag on every page. */
const MAPPINGS: Mapping[] = [
  { key: "og:site_name", setting: "siteName", label: "Site name", valid: (v) => v !== "" },
  {
    key: "twitter:site",
    setting: "twitterSite",
    label: "Twitter handle",
    valid: (v) => /^@\w{1,15}$/.test(v)
  },
  {
    key: "og:image",
    setting: "defaultImage",
    label: "Default share image",
    valid: (v) => /^(?:\/(?!\/)|https?:\/\/)\S+$/i.test(v)
  }
];

type Found = { page: number; key: string; value: string; start: number; end: number };

function isPage(file: CapturedFile): boolean {
  const lower = file.path.toLowerCase();
  if (!lower.endsWith(".html") && !lower.endsWith(".htm")) return false;
  return !PRIVATE.has(file.path.split("/")[0] ?? "");
}

/**
 * Moves the site-level share tags out of the pages and into SEO settings.
 * `og:site_name`, `twitter:site`, and `og:image` become `siteName`,
 * `twitterSite`, and `defaultImage` when one value is on more than half of the
 * pages. The tag is cut from every page that has that value, and the publish
 * writes it back from the settings. A page with another value keeps its own.
 * A shared `og:image` also turns on `preferDefaultImage`, so the pages that had
 * it keep it, and do not take their first content image instead.
 * Settings a person already chose are not overwritten: a different value stays
 * in the pages. Nothing moves when SEO is off or has `metaTags` turned off,
 * because the publish would not write the tags back.
 */
export function mapSiteMetas(result: ImportResult): ImportResult {
  const indexes: number[] = [];
  result.pages.forEach((file, index) => {
    // A page that is not UTF-8 stays as it is.
    if (isPage(file) && isUtf8(file.body)) indexes.push(index);
  });
  const total = indexes.length;
  if (total < 2) return result;
  const read = (index: number): string => decoder.decode(result.pages[index]?.body);

  const plugins = result.pages.find((file) => file.path === PLUGINS_PATH);
  let config;
  try {
    config = plugins ? parsePluginsFile(decoder.decode(plugins.body)) : emptyPluginsFile();
  } catch {
    return result;
  }
  const entry: PluginEntry | undefined = config.plugins[SEO_PLUGIN_ID];
  if (entry?.enabled === false || entry?.settings?.metaTags === false) return result;

  const found: Found[] = [];
  for (const index of indexes) {
    const html = read(index);
    const readEnd = headReadEnd(html);
    if (readEnd === null) continue;
    for (const match of html.slice(0, readEnd).matchAll(META)) {
      const attrs = readAttributes(match[1] ?? "");
      const key = (attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase();
      if (!MAPPINGS.some((mapping) => mapping.key === key)) continue;
      const start = match.index;
      found.push({
        page: index,
        key,
        value: (attrs.get("content") ?? "").trim(),
        start,
        end: start + match[0].length
      });
    }
  }

  const settings: Record<string, unknown> = { ...entry?.settings };
  const cuts = new Map<number, Array<[number, number]>>();
  const claims: NonNullable<ImportResult["report"]["pluginClaims"]> = [];
  for (const mapping of MAPPINGS) {
    const own = found.filter((tag) => tag.key === mapping.key && mapping.valid(tag.value));
    const pagesByValue = new Map<string, Set<number>>();
    for (const tag of own) {
      const set = pagesByValue.get(tag.value) ?? new Set<number>();
      set.add(tag.page);
      pagesByValue.set(tag.value, set);
    }
    let value = "";
    let count = 0;
    for (const [candidate, set] of pagesByValue) {
      if (set.size > count) {
        value = candidate;
        count = set.size;
      }
    }
    if (count * 2 <= total) continue;
    const current = settings[mapping.setting];
    if (typeof current === "string" && current !== "" && current !== value) continue;
    settings[mapping.setting] = value;
    if (mapping.setting === "defaultImage" && settings.preferDefaultImage === undefined) {
      settings.preferDefaultImage = true;
    }
    let first = "";
    for (const tag of own) {
      if (tag.value !== value) continue;
      const list = cuts.get(tag.page) ?? [];
      list.push([tag.start, tag.end]);
      cuts.set(tag.page, list);
      const path = result.pages[tag.page]?.path ?? "";
      if (first === "" || path < first) first = path;
    }
    claims.push({
      plugin: SEO_PLUGIN_ID,
      page: first,
      label: mapping.label,
      evidence: `${mapping.key} "${value}" is the same on ${count} of ${total} pages. It is now an SEO setting.`
    });
  }
  if (claims.length === 0) return result;

  const pageFiles = result.pages.map((file, index) => {
    const list = cuts.get(index);
    if (!list) return file;
    let out = read(index);
    for (const [start, end] of list.sort((a, b) => b[0] - a[0])) {
      const [from, to] = cutRange(out, start, end);
      out = out.slice(0, from) + out.slice(to);
    }
    return { ...file, body: encoder.encode(out) };
  });
  config.plugins[SEO_PLUGIN_ID] = {
    enabled: entry?.enabled ?? true,
    settings,
    source: entry?.source ?? "import"
  };
  const text = encoder.encode(serializePluginsFile(config));
  const nextPlugins: CapturedFile = plugins
    ? { ...plugins, body: text }
    : { path: PLUGINS_PATH, body: text, contentType: "application/json" };
  const files = plugins
    ? pageFiles.map((file) => (file.path === PLUGINS_PATH ? nextPlugins : file))
    : [...pageFiles, nextPlugins];
  return {
    ...result,
    pages: files,
    report: {
      ...result.report,
      pluginClaims: [...(result.report.pluginClaims ?? []), ...claims]
    }
  };
}
