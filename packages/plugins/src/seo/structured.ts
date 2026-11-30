import type { PageFacts } from "../types";
import { firstHeading } from "./content";
import { absolute, textOf, validDate } from "./html";
import type { SeoSettings } from "./settings";

type Meta = Map<string, string>;

function drop<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== "" && item !== undefined)
  ) as T;
}

export function words(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    text = segment;
  }
  return text
    .replace(/\.html?$/i, "")
    .replace(/[-_+]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function articleData(
  kind: "Article" | "NewsArticle" | "BlogPosting",
  facts: PageFacts,
  html: string,
  meta: Meta,
  settings: SeoSettings,
  url: string
): Record<string, unknown> {
  const author = meta.get("article:author") ?? meta.get("author") ?? "";
  const modified = validDate(meta.get("article:modified_time") ?? "");
  const image = facts.image ? absolute(settings.origin, facts.image) : "";
  return drop({
    "@context": "https://schema.org",
    "@type": kind,
    headline: (facts.title || firstHeading(html)).slice(0, 110),
    description: facts.description,
    image: image ? [image] : "",
    datePublished: validDate(facts.date),
    dateModified: modified,
    author: author && !/^https?:/i.test(author) ? { "@type": "Person", name: author } : "",
    publisher: settings.siteName ? { "@type": "Organization", name: settings.siteName } : "",
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    articleSection: facts.section,
    keywords: facts.tags.join(", ")
  });
}

export function eventData(
  facts: PageFacts,
  html: string,
  meta: Meta,
  settings: SeoSettings,
  url: string
): Record<string, unknown> | null {
  const start = validDate(
    meta.get("event:start_time") ??
      /<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] ??
      ""
  );
  const name = textOf(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || facts.title;
  if (!start || !name) return null;
  const place = meta.get("event:location") ?? "";
  const image = facts.image ? absolute(settings.origin, facts.image) : "";
  return drop({
    "@context": "https://schema.org",
    "@type": "Event",
    name,
    startDate: start,
    endDate: validDate(meta.get("event:end_time") ?? ""),
    description: facts.description,
    image: image ? [image] : "",
    url,
    location: place ? { "@type": "Place", name: place } : ""
  });
}

export function personData(
  facts: PageFacts,
  html: string,
  meta: Meta,
  settings: SeoSettings,
  url: string
): Record<string, unknown> | null {
  const named = [meta.get("profile:first_name"), meta.get("profile:last_name")]
    .filter(Boolean)
    .join(" ");
  const name = named || textOf(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || facts.title;
  if (!name) return null;
  return drop({
    "@context": "https://schema.org",
    "@type": "Person",
    name,
    description: facts.description,
    image: facts.image ? absolute(settings.origin, facts.image) : "",
    url
  });
}

export function breadcrumbData(
  facts: PageFacts,
  settings: SeoSettings,
  url: string
): Record<string, unknown> | null {
  const segments = facts.url
    .split("/")
    .filter(Boolean)
    .filter((part, at, all) => !(at === all.length - 1 && /^index\.html?$/i.test(part)));
  if (segments.length === 0) return null;
  const items: Array<Record<string, unknown>> = [
    { "@type": "ListItem", position: 1, name: "Home", item: absolute(settings.origin, "/") }
  ];
  segments.forEach((segment, at) => {
    const last = at === segments.length - 1;
    const path = `/${segments.slice(0, at + 1).join("/")}/`;
    items.push(
      drop({
        "@type": "ListItem",
        position: at + 2,
        name: last && facts.title ? facts.title : words(segment),
        item: last ? url : absolute(settings.origin, path)
      })
    );
  });
  return { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items };
}

/** The site itself, on its home page: its name and address. */
export function websiteData(
  facts: PageFacts,
  settings: SeoSettings,
  url: string
): Record<string, unknown> | null {
  const name = settings.siteName || facts.title;
  if (!name) return null;
  return drop({
    "@context": "https://schema.org",
    "@type": "WebSite",
    name,
    url,
    description: facts.description
  });
}

/** JSON for a `<script>`, with the characters that could end it escaped. */
export function scriptTag(data: Record<string, unknown>): string {
  const json = JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  return `<script type="application/ld+json">${json}</script>`;
}
