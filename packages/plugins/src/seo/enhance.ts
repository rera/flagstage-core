import { escapeHtml, extractPageFacts, isHtmlPath, publicUrl } from "../facts";
import { headReadEnd, insertIntoHead } from "../head";
import {
  clip,
  contentRegion,
  firstHeading,
  firstImageSource,
  firstSummary,
  titleFromPath
} from "./content";
import { readFacts } from "./facts";
import {
  absolute,
  isErrorPage,
  isPrivatePath,
  metaEntry,
  metaMap,
  tagPattern,
  textOf
} from "./html";
import type { SeoSettings } from "./settings";
import {
  articleData,
  breadcrumbData,
  eventData,
  personData,
  scriptTag,
  websiteData
} from "./structured";

/**
 * `import` adds what a page says about itself and a person may want to edit:
 * its title, description, and the matching Open Graph tags. Nothing in it
 * depends on the site's address, so changing the address later leaves the
 * pages right. `publish` adds everything else too: canonical, absolute image
 * and page addresses, Twitter cards, and structured data.
 */
export type EnhanceMode = "import" | "publish";

const TITLE = /<title\b([^>]*)>([\s\S]*?)<\/title\s*>/i;
const TITLE_TEXT = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i;
const INCLUDE = /<!--#include\b/i;
const INCLUDE_DIRECTIVE = /<!--#include\s+virtual="([^"]+)"[^>]*?-->/gi;

/** Reads the text of a shared file, by the address an include directive names. Null when there is none. */
export type IncludeReader = (virtual: string) => string | null;

/**
 * The page's head with each include directive replaced by the file it names, so
 * what is already there can be read. Null when a directive names a file that
 * cannot be read. Only the head is expanded. The body is never read through.
 */
function expandHead(html: string, headEnd: number, read: IncludeReader): string | null {
  let missing = false;
  const head = html.slice(0, headEnd).replace(INCLUDE_DIRECTIVE, (whole, virtual: string) => {
    const text = read(virtual);
    if (text === null) missing = true;
    return text ?? whole;
  });
  return missing ? null : head + html.slice(headEnd);
}

function metaTag(kind: "name" | "property", key: string, value: string): string {
  return `<meta ${kind}="${key}" content="${escapeHtml(value)}">`;
}

/**
 * Put `tag` where the head has an empty `<meta>` for `key`, which says
 * nothing and would otherwise be followed by a second tag of the same name.
 * Null when the head has none.
 */
function fillEmpty(html: string, key: string, tag: string): string | null {
  const end = headReadEnd(html) ?? 0;
  let filled = false;
  const head = html.slice(0, end).replace(tagPattern("meta"), (existing, raw: string) => {
    const entry = metaEntry(raw);
    if (filled || entry.key !== key || entry.content !== "") return existing;
    filled = true;
    return tag;
  });
  return filled ? head + html.slice(end) : null;
}

function isAbsolute(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/**
 * Add what a page is missing to its `<head>`. A tag the page has is never
 * changed, so an author's title, description, canonical, or structured data
 * is the page's own override of the defaults. An empty `<title>` or `<meta>`
 * says nothing, so it is filled where it is. Running it again on its
 * output changes nothing.
 *
 * An import sees a shared head file as an include directive. With `includes`,
 * the tags it stands for are read as if they were in the page, so the page is
 * not given a second copy of what the file has. A directive that cannot be read
 * leaves the page as it is, because anything might be in it.
 */
export function enhanceHtml(
  html: string,
  path: string,
  settings: SeoSettings,
  mode: EnhanceMode,
  includes?: IncludeReader
): string {
  const readEnd = headReadEnd(html);
  if (readEnd === null || !isHtmlPath(path) || isErrorPage(path) || isPrivatePath(path)) {
    return html;
  }
  const head = html.slice(0, readEnd);
  let seen = html;
  if (mode === "import" && INCLUDE.test(head)) {
    const expanded = includes ? expandHead(html, readEnd, includes) : null;
    if (expanded === null) return html;
    seen = expanded;
  }
  const seenHead = seen.slice(0, headReadEnd(seen) ?? 0);
  const url = publicUrl(path);
  const seo = readFacts(path, seen, settings);
  const meta = metaMap(seen);
  const origin = settings.origin;
  const self = origin ? absolute(origin, url) : "";
  const publish = mode === "publish";

  const region = contentRegion(html);
  const existingTitle = textOf(seenHead, TITLE_TEXT);
  const title = clip(
    existingTitle ||
      meta.get("og:title") ||
      firstHeading(region) ||
      titleFromPath(url) ||
      (url === "/" ? settings.siteName : ""),
    200
  );
  const description = meta.get("description") ?? meta.get("og:description") ?? firstSummary(region);

  let out = html;
  const parts: string[] = [];
  const addMeta = (kind: "name" | "property", key: string, value: string) => {
    const tag = metaTag(kind, key, value);
    const filled = fillEmpty(out, key, tag);
    if (filled === null) parts.push(tag);
    else out = filled;
  };

  if (settings.metaTags) {
    if (title && !existingTitle) {
      if (TITLE.test(head)) {
        const filled = head.replace(
          TITLE,
          (_all, attrs: string) => `<title${attrs}>${escapeHtml(title)}</title>`
        );
        out = filled + html.slice(readEnd);
      } else parts.push(`<title>${escapeHtml(title)}</title>`);
    }
    if (description && !meta.has("description")) {
      addMeta("name", "description", description);
    }
    if (!seo.noindex) {
      if (title && !meta.has("og:title")) addMeta("property", "og:title", title);
      if (description && !meta.has("og:description")) {
        addMeta("property", "og:description", description);
      }
      if (!meta.has("og:type")) {
        addMeta("property", "og:type", seo.kind === "Article" ? "article" : "website");
      }
    }
  }

  const facts = publish ? extractPageFacts(path, html) : null;
  const image = facts
    ? facts.image ||
      (settings.preferDefaultImage ? settings.defaultImage : "") ||
      firstImageSource(region) ||
      settings.defaultImage
    : "";
  const shownImage = absolute(origin, image);

  if (publish && settings.metaTags && !seo.noindex) {
    if (self && !meta.has("og:url")) addMeta("property", "og:url", self);
    if (settings.siteName && !meta.has("og:site_name")) {
      addMeta("property", "og:site_name", settings.siteName);
    }
    if (isAbsolute(shownImage) && !meta.has("og:image")) {
      addMeta("property", "og:image", shownImage);
    }
    if (!meta.has("twitter:card")) {
      addMeta("name", "twitter:card", isAbsolute(shownImage) ? "summary_large_image" : "summary");
    }
    if (title && !meta.has("twitter:title")) addMeta("name", "twitter:title", title);
    if (description && !meta.has("twitter:description")) {
      addMeta("name", "twitter:description", description);
    }
    if (isAbsolute(shownImage) && !meta.has("twitter:image")) {
      addMeta("name", "twitter:image", shownImage);
    }
    if (settings.twitterSite && !meta.has("twitter:site")) {
      addMeta("name", "twitter:site", settings.twitterSite);
    }
  }

  if (publish && settings.canonical && self && seo.canonical === "" && !seo.noindex) {
    parts.push(`<link rel="canonical" href="${escapeHtml(self)}">`);
  }

  if (facts && settings.structuredData && !seo.noindex) {
    const where = self || url;
    const known = {
      ...facts,
      title: facts.title || title,
      description: facts.description || description,
      image
    };
    const has = new Set(seo.types);
    const blocks: Array<Record<string, unknown> | null> = [];
    if (seo.kind === "Event" && !has.has("Event")) {
      blocks.push(eventData(known, html, meta, settings, where));
    } else if (seo.kind === "Person" && !has.has("Person")) {
      blocks.push(personData(known, html, meta, settings, where));
    } else if (
      (seo.kind === "Article" || seo.kind === "NewsArticle" || seo.kind === "BlogPosting") &&
      !["Article", "NewsArticle", "BlogPosting"].some((type) => has.has(type)) &&
      known.title
    ) {
      blocks.push(articleData(seo.kind, known, html, meta, settings, where));
    }
    if (self && url === "/" && !has.has("WebSite")) blocks.push(websiteData(known, settings, self));
    if (settings.breadcrumbs && !has.has("BreadcrumbList")) {
      blocks.push(breadcrumbData(known, settings, where));
    }
    for (const block of blocks) if (block) parts.push(scriptTag(block));
  }

  if (parts.length === 0) return out;
  return insertIntoHead(out, parts.join("\n")) ?? out;
}
