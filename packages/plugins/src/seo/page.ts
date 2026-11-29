import { escapeHtml, readAttributes } from "../facts";
import { canonicalOf, metaMap, textOf } from "./html";
import { enhanceHtml } from "./enhance";
import type { SeoSettings } from "./settings";

/**
 * A page's own SEO fields. Each one is a tag in the page's `<head>`, so it
 * is the page's override of the site's defaults and travels with the page.
 * An empty string takes the tag away, so the default applies again.
 */
export type PageSeo = {
  title?: string;
  description?: string;
  image?: string;
  canonical?: string;
  noindex?: boolean;
};

export type PageSeoView = {
  title: string;
  description: string;
  image: string;
  canonical: string;
  noindex: boolean;
};

const HEAD_END = /<\/head\s*>/i;
const TITLE = /<title\b([^>]*)>[\s\S]*?<\/title\s*>/i;

export class PageSeoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageSeoError";
  }
}

function metaKey(tag: string): string {
  const attrs = readAttributes(tag.replace(/^<meta\b/i, "").replace(/\/?>$/, ""));
  return (attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase();
}

function withMeta(
  html: string,
  kind: "name" | "property",
  key: string,
  value: string | null
): string {
  let found = false;
  const tag = value === null ? "" : `<meta ${kind}="${key}" content="${escapeHtml(value)}">`;
  const out = html.replace(/<meta\b[^>]*>/gi, (existing) => {
    if (metaKey(existing) !== key) return existing;
    if (found) return "";
    found = true;
    return tag;
  });
  if (found || value === null) return out;
  return out.replace(HEAD_END, (close) => `${tag}\n${close}`);
}

function withCanonical(html: string, href: string | null): string {
  let found = false;
  const tag = href === null ? "" : `<link rel="canonical" href="${escapeHtml(href)}">`;
  const out = html.replace(/<link\b[^>]*>/gi, (existing) => {
    const attrs = readAttributes(existing.replace(/^<link\b/i, "").replace(/\/?>$/, ""));
    if (!(attrs.get("rel") ?? "").toLowerCase().split(/\s+/).includes("canonical")) {
      return existing;
    }
    if (found) return "";
    found = true;
    return tag;
  });
  if (found || href === null) return out;
  return out.replace(HEAD_END, (close) => `${tag}\n${close}`);
}

function checkAddress(name: string, value: string): void {
  if (value !== "" && !/^(?:\/|https?:\/\/)\S+$/i.test(value)) {
    throw new PageSeoError(`${name} starts with / or https://.`);
  }
}

/** Set a page's own SEO tags. Throws {@link PageSeoError} for a page with no head or a value that cannot be used. */
export function setPageSeo(html: string, patch: PageSeo): string {
  if (!HEAD_END.test(html)) throw new PageSeoError("The page has no <head> to put tags in.");
  let out = html;
  if (patch.title !== undefined) {
    const title = patch.title.replace(/\s+/g, " ").trim();
    if (title === "") throw new PageSeoError("A page needs a title. Give it some text.");
    out = TITLE.test(out)
      ? out.replace(TITLE, (_all, attrs: string) => `<title${attrs}>${escapeHtml(title)}</title>`)
      : out.replace(HEAD_END, (close) => `<title>${escapeHtml(title)}</title>\n${close}`);
    out = withMeta(out, "property", "og:title", title);
    if (metaMap(out).has("twitter:title")) out = withMeta(out, "name", "twitter:title", title);
  }
  if (patch.description !== undefined) {
    const text = patch.description.replace(/\s+/g, " ").trim();
    const value = text === "" ? null : text;
    out = withMeta(out, "name", "description", value);
    out = withMeta(out, "property", "og:description", value);
    if (metaMap(out).has("twitter:description")) {
      out = withMeta(out, "name", "twitter:description", value);
    }
  }
  if (patch.image !== undefined) {
    checkAddress("The image", patch.image);
    const value = patch.image === "" ? null : patch.image;
    out = withMeta(out, "property", "og:image", value);
    if (metaMap(out).has("twitter:image")) out = withMeta(out, "name", "twitter:image", value);
  }
  if (patch.canonical !== undefined) {
    checkAddress("The canonical address", patch.canonical);
    out = withCanonical(out, patch.canonical === "" ? null : patch.canonical);
  }
  if (patch.noindex !== undefined) {
    out = withMeta(out, "name", "robots", patch.noindex ? "noindex" : null);
  }
  return out;
}

/** What the page says, with the site's defaults filled in as a publish would. */
export function readPageSeo(html: string, path: string, settings: SeoSettings): PageSeoView {
  const full = enhanceHtml(html, path, settings, "publish");
  const meta = metaMap(full);
  return {
    title: textOf(full, /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i),
    description: meta.get("description") ?? "",
    image: meta.get("og:image") ?? "",
    canonical: canonicalOf(full),
    noindex: /\bnoindex\b|\bnone\b/i.test(meta.get("robots") ?? "")
  };
}
