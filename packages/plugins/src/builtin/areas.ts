import { decodeEntities, readAttributes } from "../facts";

/**
 * Helpers for `discover` functions that look for a list of links inside a
 * labelled area of a page, such as a "Related stories" list or a "Top
 * stories" list. They work on the text of the page and keep its markup.
 */

export type ListArea = {
  /** Character range of the whole `<ul>` or `<ol>`. */
  start: number;
  end: number;
  /** The list's opening tag, as written. */
  open: string;
  close: string;
  /** Internal link targets in order, as site paths. */
  links: string[];
  /** One `<li>` rewritten as a collection item template. */
  item: string;
};

export type AreaMatch = {
  /** Class or id words that mark a container. Matched against whole words. */
  words: RegExp;
  /** A heading in the container that marks it. */
  heading: RegExp;
};

const CONTAINER = /<(section|aside|div|nav)\b([^>]*)>/gi;

/** The end of the element that opens at `start`, counting nested elements of the same name. */
export function elementEnd(html: string, start: number, name: string): number {
  const tag = new RegExp(`<(/?)${name}\\b[^>]*>`, "gi");
  tag.lastIndex = start;
  let depth = 0;
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    if (match[0].endsWith("/>")) continue;
    depth += match[1] ? -1 : 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return -1;
}

function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Lists of internal links inside containers that look like `match`, outermost
 * first. A list is returned once, and only when it has at least `minLinks`
 * links to this site.
 */
export function findListAreas(
  html: string,
  match: AreaMatch,
  pageUrl: string | undefined,
  minLinks: number
): ListArea[] {
  const found: ListArea[] = [];
  let skipTo = 0;
  const containers = new RegExp(CONTAINER.source, "gi");
  for (let open = containers.exec(html); open; open = containers.exec(html)) {
    if (open.index < skipTo) continue;
    const end = elementEnd(html, open.index, open[1] ?? "div");
    if (end < 0) continue;
    const inner = html.slice(open.index + open[0].length, end);
    const attrs = readAttributes(open[2] ?? "");
    const label = `${attrs.get("class") ?? ""} ${attrs.get("id") ?? ""}`.toLowerCase();
    const heading = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(inner);
    const marked =
      match.words.test(label) || (heading !== null && match.heading.test(textOf(heading[2] ?? "")));
    if (!marked) continue;
    const list = firstList(inner, open.index + open[0].length, pageUrl, minLinks);
    if (!list) continue;
    found.push(list);
    skipTo = end;
  }
  return found;
}

function firstList(
  html: string,
  offset: number,
  pageUrl: string | undefined,
  minLinks: number
): ListArea | null {
  const lists = /<(ul|ol)\b[^>]*>/gi;
  for (let open = lists.exec(html); open; open = lists.exec(html)) {
    const end = elementEnd(html, open.index, open[1] ?? "ul");
    if (end < 0) continue;
    const name = open[1] ?? "ul";
    const body = html.slice(open.index + open[0].length, end - `</${name}>`.length);
    const items = [...body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
    const links: string[] = [];
    for (const item of items) {
      const href = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(item[1] ?? "");
      const target = internalPath(decodeEntities(href?.[1] ?? href?.[2] ?? ""), pageUrl);
      if (target) links.push(target);
    }
    if (links.length < minLinks) continue;
    const first = items[0];
    return {
      start: offset + open.index,
      end: offset + end,
      open: open[0],
      close: `</${name}>`,
      links,
      item: itemTemplate(first?.[0] ?? "", first?.[1] ?? "")
    };
  }
  return null;
}

/** A site path for a link that stays on the page's own site, or null. */
export function internalPath(href: string, pageUrl: string | undefined): string | null {
  const value = href.trim();
  if (value === "" || value.startsWith("#")) return null;
  if (/^(mailto|tel|javascript|data):/i.test(value)) return null;
  let path = value;
  if (/^(https?:)?\/\//i.test(value)) {
    let origin = "";
    try {
      origin = pageUrl ? new URL(pageUrl).host : "";
    } catch {
      origin = "";
    }
    let url: URL;
    try {
      url = new URL(value.startsWith("//") ? `https:${value}` : value);
    } catch {
      return null;
    }
    if (!origin || url.host !== origin) return null;
    path = url.pathname;
  } else if (!value.startsWith("/")) {
    return null;
  }
  path = path.split(/[?#]/)[0] ?? "";
  return path === "" ? null : path;
}

/**
 * The first `<li>` as the template for each item: its link points at `{{url}}`
 * and reads `{{title}}`. The `<li>` and the link keep their own attributes.
 */
function itemTemplate(whole: string, inner: string): string {
  const open = /^<li\b[^>]*>/i.exec(whole)?.[0] ?? "<li>";
  const link = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(inner);
  if (!link) return `${open}<a href="{{url}}">{{title}}</a></li>\n`;
  const attrs = (link[1] ?? "").replace(/\bhref\s*=\s*(?:"[^"]*"|'[^']*')/i, 'href="{{url}}"');
  return `${open}<a${attrs}>{{title}}</a></li>\n`;
}

/** Wrap a list's own tags around a collection block. */
export function collectionList(area: ListArea, attributes: string): string {
  return `${area.open}<!--#collection ${attributes} -->${area.item}<!--#collection /-->${area.close}`;
}
