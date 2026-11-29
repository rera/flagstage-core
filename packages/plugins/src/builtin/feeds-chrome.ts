import { decodeEntities, readAttributes } from "../facts";
import type { ChromeFeed, NavItem } from "./feeds-schema";

type Element = { tag: string; attrs: Map<string, string>; children: Node[] };
type Node = Element | string;

const VOID = new Set(["area", "br", "hr", "img", "input", "link", "meta", "source", "wbr"]);
const DROPPED = new Set(["script", "style", "template", "noscript"]);
const BLOCKS = new Set([
  "address",
  "article",
  "aside",
  "br",
  "div",
  "footer",
  "header",
  "li",
  "p",
  "section"
]);
const HEADING = /^h[1-6]$/;
const LIST = new Set(["ul", "ol"]);
const MAX_NAV_DEPTH = 3;
const INCLUDE = /<!--#include\b([\s\S]*?)-->/gi;
const INCLUDE_VIRTUAL = /(?:^|\s)virtual\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const MAX_INCLUDE_DEPTH = 6;

/**
 * Text of an include with the includes inside it filled in. `read` takes a
 * source path such as `_inc/header.html` and returns null for a missing file.
 */
export function resolveIncludes(
  text: string,
  read: (path: string) => string | null,
  depth = 0
): string {
  if (depth >= MAX_INCLUDE_DEPTH) return text.replace(INCLUDE, "");
  return text.replace(INCLUDE, (_whole, attributes: string) => {
    const match = INCLUDE_VIRTUAL.exec(attributes);
    const virtual = match?.[1] ?? match?.[2] ?? "";
    if (!virtual.startsWith("/_inc/") || virtual.split("/").includes("..")) return "";
    const inner = read(virtual.slice(1));
    return inner === null ? "" : resolveIncludes(inner, read, depth + 1);
  });
}

/** A forgiving parse. It does not need valid HTML, only tags that open and close in a sensible order. */
function parse(html: string): Element {
  const root: Element = { tag: "#root", attrs: new Map(), children: [] };
  const stack: Element[] = [root];
  const top = () => stack[stack.length - 1] as Element;
  const pattern = /<!--[\s\S]*?-->|<(\/)?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let cursor = 0;
  for (const match of html.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at < cursor) continue;
    if (at > cursor) top().children.push(html.slice(cursor, at));
    cursor = at + match[0].length;
    const name = match[2]?.toLowerCase();
    if (!name) continue;
    if (match[1]) {
      const open = stack.map((el) => el.tag).lastIndexOf(name);
      if (open > 0) stack.length = open;
      continue;
    }
    if (DROPPED.has(name)) {
      const close = new RegExp(`</${name}\\s*>`, "i");
      const rest = html.slice(cursor);
      const end = close.exec(rest);
      cursor += end ? end.index + end[0].length : rest.length;
      continue;
    }
    if (name === "li") {
      const tags = stack.map((el) => el.tag);
      const li = tags.lastIndexOf("li");
      const list = Math.max(tags.lastIndexOf("ul"), tags.lastIndexOf("ol"));
      if (li > list && li > 0) stack.length = li;
    }
    const element: Element = {
      tag: name,
      attrs: readAttributes((match[3] ?? "").replace(/\/\s*$/, "")),
      children: []
    };
    top().children.push(element);
    if (!VOID.has(name) && !/\/\s*$/.test(match[3] ?? "")) stack.push(element);
  }
  if (cursor < html.length) top().children.push(html.slice(cursor));
  return root;
}

function elements(node: Element): Element[] {
  return node.children.filter((child): child is Element => typeof child !== "string");
}

function findFirst(node: Element, tag: string): Element | null {
  for (const child of elements(node)) {
    if (child.tag === tag) return child;
    const inner = findFirst(child, tag);
    if (inner) return inner;
  }
  return null;
}

/** Lists under `node` that are not inside another list. */
function topLists(node: Element): Element[] {
  const found: Element[] = [];
  for (const child of elements(node)) {
    if (LIST.has(child.tag)) found.push(child);
    else found.push(...topLists(child));
  }
  return found;
}

/** Anchors under `node`, not looking inside a list when `stopAtLists` is set. */
function anchors(node: Element, stopAtLists = false): Element[] {
  const found: Element[] = [];
  for (const child of elements(node)) {
    if (child.tag === "a") found.push(child);
    else if (!(stopAtLists && LIST.has(child.tag))) found.push(...anchors(child, stopAtLists));
  }
  return found;
}

function textOf(node: Node, skip: (el: Element) => boolean = () => false): string {
  if (typeof node === "string") return node;
  if (skip(node)) return "";
  return node.children.map((child) => textOf(child, skip)).join("");
}

function clean(value: string): string {
  return decodeEntities(value).replace(/\s+/g, " ").trim();
}

export function isSafeHref(value: string): boolean {
  const href = value.trim();
  const normalized = [...href].filter((character) => character > " ").join("");
  return (
    normalized !== "" &&
    !normalized.startsWith("#") &&
    !/^(?:javascript|data|vbscript):/i.test(normalized)
  );
}

function hrefOf(anchor: Element | undefined): string | undefined {
  const href = anchor?.attrs.get("href")?.trim() ?? "";
  return isSafeHref(href) ? href : undefined;
}

function itemFor(
  label: string,
  anchor: Element | undefined,
  children: NavItem[] | undefined
): NavItem | null {
  const href = hrefOf(anchor);
  if (!label || (!href && !children?.length)) return null;
  return { label, ...(href ? { href } : {}), ...(children?.length ? { children } : {}) };
}

function menuItems(container: Element, depth: number): NavItem[] {
  const lists = topLists(container);
  const out: NavItem[] = [];
  if (lists.length === 0) {
    for (const anchor of anchors(container)) {
      const item = itemFor(clean(textOf(anchor)), anchor, undefined);
      if (item) out.push(item);
    }
    return out;
  }
  for (const list of lists) {
    for (const li of elements(list).filter((child) => child.tag === "li")) {
      const anchor = anchors(li, true)[0];
      const label = clean(anchor ? textOf(anchor) : textOf(li, (el) => LIST.has(el.tag)));
      const nested = depth < MAX_NAV_DEPTH ? menuItems(li, depth + 1) : [];
      const children = anchor ? nested.filter((item) => item.href !== hrefOf(anchor)) : nested;
      const item = itemFor(label, anchor, children.length > 0 ? children : undefined);
      if (item) out.push(item);
    }
  }
  return out;
}

/** The first `<nav>` of a header, as nested links. The whole header when it has no `<nav>`. */
export function navigationFrom(html: string): ChromeFeed["navigation"] {
  const root = parse(html);
  const container = findFirst(root, "nav") ?? root;
  return menuItems(container, 1) as ChromeFeed["navigation"];
}

/** Link groups and plain text lines from a footer. */
export function footerFrom(html: string): ChromeFeed["footer"] {
  const root = parse(html);
  const container = findFirst(root, "footer") ?? root;
  const groups: ChromeFeed["footer"]["groups"] = [];
  const inLists = new Set<Element>();
  let heading = "";

  const walk = (node: Element, label: string) => {
    for (const child of elements(node)) {
      if (HEADING.test(child.tag)) {
        heading = clean(textOf(child));
      } else if (LIST.has(child.tag)) {
        const links = anchors(child).flatMap((anchor) => {
          const href = hrefOf(anchor);
          const text = clean(textOf(anchor));
          inLists.add(anchor);
          return href && text ? [{ label: text, href }] : [];
        });
        if (links.length > 0) groups.push({ title: heading || label, links });
        heading = "";
      } else if (child.tag === "nav" && topLists(child).length === 0) {
        const links = anchors(child).flatMap((anchor) => {
          const href = hrefOf(anchor);
          const text = clean(textOf(anchor));
          inLists.add(anchor);
          return href && text ? [{ label: text, href }] : [];
        });
        if (links.length > 0) {
          groups.push({
            title: heading || clean(child.attrs.get("aria-label") ?? ""),
            links
          });
        }
        heading = "";
      } else {
        walk(child, child.tag === "nav" ? clean(child.attrs.get("aria-label") ?? "") : label);
      }
    }
  };
  walk(container, "");

  const loose = anchors(container).flatMap((anchor) => {
    const href = hrefOf(anchor);
    const text = clean(textOf(anchor));
    return !inLists.has(anchor) && href && text ? [{ label: text, href }] : [];
  });
  if (loose.length > 0) groups.push({ title: "", links: loose });

  const lines: string[] = [];
  let line = "";
  const flush = () => {
    const text = clean(line);
    if (text) lines.push(text);
    line = "";
  };
  const gather = (node: Node) => {
    if (typeof node === "string") {
      line += node;
      return;
    }
    if (LIST.has(node.tag) || node.tag === "a" || HEADING.test(node.tag)) return;
    const block = BLOCKS.has(node.tag);
    if (block) flush();
    for (const child of node.children) gather(child);
    if (block) flush();
  };
  for (const child of container.children) gather(child);
  flush();

  return { groups, text: lines };
}
