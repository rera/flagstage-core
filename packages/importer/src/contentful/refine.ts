import { lookup } from "./data";
import {
  applyEdits,
  attr,
  decodeEntities,
  elements,
  normalizeText,
  parseHtml,
  type Edit,
  type ElementNode
} from "./html";
import type { Sample } from "./derive";
import { slugOf } from "./template";

/**
 * Finishing passes over a derived template.
 *
 * Derivation binds the values it can find as text and as list rows. These
 * passes cover what a page shows through its markup and not its text, and
 * make the template safe for pages whose entry lacks a field the sampled page
 * had:
 *
 * - a link whose address is one of the entry's fields, or a linked entry's
 *   page (`<a href="/articles/x">`), reads that field, through `|href`;
 * - a link into a taxonomy (`/topics/instruction`) whose text is a bound field
 *   keeps the slug in step with it;
 * - an image address inside JSON-LD reads the entry's image;
 * - an element that holds nothing but one bound field, and a list with its
 *   heading, are dropped when the field or list is empty.
 *
 * It only splices the markup it recognises. Everything else is untouched.
 */

const TEXT_TAGS = new Set([
  "p",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "figcaption",
  "blockquote",
  "span",
  "time",
  "small",
  "dd"
]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const LIST_HOLDERS = new Set(["ul", "ol", "div", "nav"]);
const WRAPPERS = new Set(["section", "aside", "div"]);
const ONLY_PLACEHOLDER = /^\{\{cf\.([A-Za-z0-9_.]+)(?:\|[a-z]+(?::[a-z]+)?)*\}\}$/;

function addressKey(value: string, origin: string): string | null {
  const trimmed = decodeEntities(value).trim();
  if (!/^(https?:\/\/|\/(?!\/))\S*$/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed, origin);
    const same = url.origin === new URL(origin).origin;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return same ? `${path}${url.search}` : trimmed;
  } catch {
    return null;
  }
}

function hrefEdits(html: string, els: ElementNode[], sample: Sample, origin: string): Edit[] {
  const edits: Edit[] = [];
  const byAddress = new Map<string, string>();
  for (const candidate of sample.candidates) {
    if (candidate.kind !== "text" || candidate.item || candidate.path === "url") continue;
    const key = addressKey(candidate.text, origin);
    if (key && !byAddress.has(key)) byAddress.set(key, candidate.path);
  }
  for (const el of els) {
    const href = el.attrs.find((item) => item.name === "href" && item.start >= 0);
    if (!href || href.value.includes("{{")) continue;
    const key = addressKey(href.value, origin);
    const path = key ? byAddress.get(key) : undefined;
    if (path) {
      edits.push({ start: href.start, end: href.end, text: `{{cf.${path}|href}}` });
      continue;
    }
    const inner = html.slice(el.openEnd, el.closeStart).trim();
    const placeholder = ONLY_PLACEHOLDER.exec(inner);
    const field = placeholder?.[1];
    if (!field) continue;
    const value = lookup(sample.data, field);
    if (typeof value !== "string") continue;
    const slug = slugOf(value);
    const raw = html.slice(href.start, href.end);
    const at = slug ? raw.replace(/\/+$/, "").lastIndexOf(`/${slug}`) : -1;
    if (at !== -1) {
      const start = href.start + at + 1;
      edits.push({ start, end: start + slug.length, text: `{{cf.${field}|slug}}` });
    }
  }
  return edits;
}

function jsonLdEdits(html: string, els: ElementNode[], sample: Sample): Edit[] {
  const edits: Edit[] = [];
  const assets = sample.candidates.filter(
    (candidate) => candidate.kind === "asset" && candidate.assetId && !candidate.item
  );
  if (assets.length === 0) return edits;
  for (const el of els) {
    if (el.tag !== "script" || !(attr(el, "type") ?? "").includes("ld+json")) continue;
    const body = html.slice(el.openEnd, el.closeStart);
    for (const match of body.matchAll(/"((?:https?:)?\/\/[^"\\]+)"/g)) {
      const address = match[1] ?? "";
      const asset = assets.find((candidate) => address.includes(candidate.assetId ?? "\u0000"));
      if (!asset) continue;
      const start = el.openEnd + (match.index ?? 0) + 1;
      edits.push({ start, end: start + address.length, text: `{{cf.${asset.path}.remote|json}}` });
    }
  }
  return edits;
}

function blockSpans(html: string): Array<{ path: string; start: number; end: number }> {
  const spans: Array<{ path: string; start: number; end: number }> = [];
  const re = /<!--cf:(each|if|unless) ([A-Za-z0-9_.]+)[^>]*?-->|<!--cf:end-->/g;
  const stack: Array<{ kind: string; path: string; start: number }> = [];
  for (let match = re.exec(html); match; match = re.exec(html)) {
    if (match[1]) {
      stack.push({ kind: match[1], path: match[2] ?? "", start: match.index });
    } else {
      const open = stack.pop();
      if (open && open.kind === "each" && stack.length === 0) {
        spans.push({ path: open.path, start: open.start, end: match.index + match[0].length });
      }
    }
  }
  return spans;
}

function isBlank(html: string, start: number, end: number): boolean {
  return html.slice(start, end).trim() === "";
}

function optionalEdits(html: string, els: ElementNode[]): Edit[] {
  const edits: Edit[] = [];
  const guarded = (el: ElementNode, path: string) =>
    html.slice(0, el.start).trimEnd().endsWith(`<!--cf:if ${path}-->`);
  const insideBlock = (el: ElementNode) => {
    const before = html.slice(0, el.start);
    const opens = (before.match(/<!--cf:(each|if|unless) /g) ?? []).length;
    const closes = (before.match(/<!--cf:end-->/g) ?? []).length;
    return opens > closes;
  };
  for (const el of els) {
    if (!TEXT_TAGS.has(el.tag) || insideBlock(el)) continue;
    const inner = html.slice(el.openEnd, el.closeStart).trim();
    const field = ONLY_PLACEHOLDER.exec(inner)?.[1];
    if (!field || guarded(el, field)) continue;
    edits.push({ start: el.start, end: el.start, text: `<!--cf:if ${field}-->` });
    edits.push({ start: el.end, end: el.end, text: "<!--cf:end-->" });
  }

  for (const span of blockSpans(html)) {
    let holder: ElementNode | null = null;
    for (const el of els) {
      if (!LIST_HOLDERS.has(el.tag) || el.openEnd > span.start || el.closeStart < span.end) {
        continue;
      }
      if (isBlank(html, el.openEnd, span.start) && isBlank(html, span.end, el.closeStart)) {
        holder = el;
      }
    }
    if (!holder || insideBlock(holder) || guarded(holder, span.path)) continue;
    let wrap: ElementNode = holder;
    const parent = holder.parent;
    if (parent && WRAPPERS.has(parent.tag)) {
      const others = parent.children.filter((child) => child !== holder);
      const onlyHeadings = others.every(
        (child) =>
          (child.kind === "text" && normalizeText(child.raw) === "") ||
          (child.kind === "el" && HEADINGS.has(child.tag))
      );
      if (onlyHeadings && !insideBlock(parent)) wrap = parent;
    }
    edits.push({ start: wrap.start, end: wrap.start, text: `<!--cf:if ${span.path}-->` });
    edits.push({ start: wrap.end, end: wrap.end, text: "<!--cf:end-->" });
  }
  return edits;
}

/** An unquoted value ends at whitespace, and escaping does not touch whitespace, so a value could add attributes. */
function quoteEdits(html: string, els: ElementNode[]): Edit[] {
  const edits: Edit[] = [];
  for (const el of els) {
    for (const item of el.attrs) {
      if (item.start < 0 || html[item.start - 1] === '"' || html[item.start - 1] === "'") continue;
      const raw = html.slice(item.start, item.end);
      if (!raw.includes("{{")) continue;
      edits.push({ start: item.start, end: item.end, text: `"${raw.replace(/"/g, "&quot;")}"` });
    }
  }
  return edits;
}

export function refineTemplate(html: string, sample: Sample, origin: string): string {
  const first = parseHtml(html);
  const els = elements(first.root);
  const edits = [...hrefEdits(html, els, sample, origin), ...jsonLdEdits(html, els, sample)];
  const next = applyEdits(html, edits);
  const second = parseHtml(next);
  const optional = applyEdits(next, optionalEdits(next, elements(second.root)));
  return applyEdits(optional, quoteEdits(optional, elements(parseHtml(optional).root)));
}
