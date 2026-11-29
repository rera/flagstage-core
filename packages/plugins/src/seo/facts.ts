import { publicUrl } from "../facts";
import { canonicalOf, jsonLdTypes, metaMap } from "./html";
import type { SchemaType, SeoSettings } from "./settings";

/** What SEO keeps in a page's index record. It is stored between builds, so it stays small and plain. */
export type SeoFacts = {
  noindex: boolean;
  canonical: string;
  types: string[];
  kind: SchemaType | "";
  lang: string;
  modified: string;
};

const matchers = new WeakMap<SeoSettings["schemas"], Array<{ test: RegExp; type: SchemaType }>>();

function globRegExp(pattern: string): RegExp {
  const body = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[\\s\\S]*");
  return new RegExp(`^${body}$`);
}

function schemaMatchers(settings: SeoSettings) {
  let list = matchers.get(settings.schemas);
  if (!list) {
    list = settings.schemas.map((entry) => ({ test: globRegExp(entry.match), type: entry.type }));
    matchers.set(settings.schemas, list);
  }
  return list;
}

export function kindFor(
  settings: SeoSettings,
  url: string,
  meta: Map<string, string>
): SeoFacts["kind"] {
  for (const entry of schemaMatchers(settings)) if (entry.test.test(url)) return entry.type;
  const type = (meta.get("og:type") ?? "").toLowerCase();
  if (type === "article") return "Article";
  if (type === "profile") return "Person";
  if (meta.has("event:start_time")) return "Event";
  return "";
}

export function readFacts(path: string, html: string, settings: SeoSettings): SeoFacts {
  const meta = metaMap(html);
  const robots = (meta.get("robots") ?? "").toLowerCase();
  const lang = /<html\b[^>]*?\blang\s*=\s*["']?([A-Za-z]{2,3})/i.exec(html)?.[1] ?? "";
  return {
    noindex: /\bnoindex\b|\bnone\b/.test(robots),
    canonical: canonicalOf(html),
    types: jsonLdTypes(html),
    kind: kindFor(settings, publicUrl(path), meta),
    lang: lang.toLowerCase(),
    modified: meta.get("article:modified_time") ?? meta.get("og:updated_time") ?? ""
  };
}
