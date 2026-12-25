import type { ContentGraph } from "./graph";
import { areaAttributes, type DetectedArea } from "./areas";
import { isAssetValue, isDate, isHtml, lookup, type DataObject, type DataValue } from "./data";
import { escapeAttr, escapeHtml, safeHref } from "./env";
import type { TypeAnalysis } from "./model";

/**
 * The template language.
 *
 * A template is the HTML of a real published page with the entry's values
 * replaced by placeholders. It is plain HTML so a person or the editing agent
 * can change it.
 *
 *   {{cf.title}}             the value, HTML-escaped
 *   {{{cf.body}}}            rendered HTML, not escaped. Plain text is still escaped.
 *   {{cf.date|date:long}}    a date: iso, ymd, long, medium, or short
 *   {{cf.title|json}}        a JSON string body, for application/ld+json
 *   {{cf.url|href}}         a link address. Only http, https, mailto, tel, and site paths pass.
 *   <!--cf:if image-->…<!--cf:else-->…<!--cf:end-->      when the value exists, else the other part
 *   <!--cf:unless image-->…<!--cf:end-->                 when it does not
 *   <!--cf:each tags-->…{{cf.item.label}}…<!--cf:end-->  once per list item
 *   <!--cf:each tags as tag limit=3-->…{{cf.tag.label}}…<!--cf:else-->…<!--cf:end-->
 *                           `as` names the item, `limit` keeps the first few, `else` is the empty list
 *   {{cf.loop.index}}       inside a row: index (from 1), count, first, last
 *
 * A path is a field ID (`headline`), a field of a linked entry
 * (`author.name`), or a role alias (`title`, `summary`, `body`, `image`,
 * `date`, `url`).
 */

const PLACEHOLDER = /\{\{(\{?)cf\.([A-Za-z0-9_.]+)((?:\|[a-z]+(?::[a-z]+)?)*)\}\}\}?/g;
const TAG =
  /<!--cf:(?:(each|if|unless) ([A-Za-z0-9_.]+)(?: as ([A-Za-z][A-Za-z0-9_]*))?(?: limit=(\d+))?|(else)|(end))-->/g;

type Block = {
  kind: "each" | "if" | "unless";
  path: string;
  alias: string | undefined;
  limit: number | undefined;
  main: Node[];
  other: Node[] | null;
};
type Node = string | Block;
type Frame = { open: RegExpExecArray | null; nodes: Node[]; main: Node[] | null };

function parseTemplate(template: string): Node[] {
  const stack: Frame[] = [{ open: null, nodes: [], main: null }];
  const top = (): Frame => stack[stack.length - 1] as Frame;
  let cursor = 0;
  TAG.lastIndex = 0;
  for (let match = TAG.exec(template); match; match = TAG.exec(template)) {
    top().nodes.push(template.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    if (match[1]) {
      stack.push({ open: match, nodes: [], main: null });
    } else if (match[5]) {
      const frame = top();
      if (frame.open && frame.main === null) {
        frame.main = frame.nodes;
        frame.nodes = [];
      } else {
        frame.nodes.push(match[0]);
      }
    } else if (stack.length > 1) {
      const frame = stack.pop() as Frame;
      const open = frame.open as RegExpExecArray;
      top().nodes.push({
        kind: open[1] as Block["kind"],
        path: open[2] ?? "",
        alias: open[3],
        limit: open[4] ? Number(open[4]) : undefined,
        main: frame.main ?? frame.nodes,
        other: frame.main ? frame.nodes : null
      });
    } else {
      top().nodes.push(match[0]);
    }
  }
  top().nodes.push(template.slice(cursor));
  while (stack.length > 1) {
    const frame = stack.pop() as Frame;
    const open = frame.open as RegExpExecArray;
    top().nodes.push(
      open[0],
      ...(frame.main ? [...frame.main, "<!--cf:else-->", ...frame.nodes] : frame.nodes)
    );
  }
  return top().nodes;
}

type Track = Set<string> | undefined;

function renderNodes(
  nodes: readonly Node[],
  data: DataObject,
  track: Track,
  graph?: ContentGraph
): string {
  let out = "";
  for (const node of nodes) {
    if (typeof node === "string") {
      out += fill(node, data, track);
      continue;
    }
    const value = lookup(data, node.path);
    // A missing lookup during discovery is not yet a false condition.
    if (graph?.waitingForLinks) continue;
    if (node.kind === "each") {
      if (Array.isArray(value) && value.length > 0) {
        const items = node.limit === undefined ? value : value.slice(0, node.limit);
        items.forEach((item, index) => {
          // Inherit fields without evaluating unused links when entering a loop.
          const scope: DataObject = Object.create(data);
          const loop = {
            index: index + 1,
            count: items.length,
            first: index === 0,
            last: index === items.length - 1
          };
          Object.defineProperty(scope, "item", { value: item, configurable: true });
          Object.defineProperty(scope, "loop", { value: loop, configurable: true });
          if (node.alias) Object.defineProperty(scope, node.alias, { value: item });
          out += renderNodes(node.main, scope, undefined, graph);
        });
      } else if (node.other) {
        out += renderNodes(node.other, data, track, graph);
      }
      continue;
    }
    const show = truthy(value) === (node.kind === "if");
    if (show) out += renderNodes(node.main, data, track, graph);
    else if (node.other) out += renderNodes(node.other, data, track, graph);
  }
  return out;
}

export function renderTemplate(template: string, data: DataObject, graph?: ContentGraph): string {
  return renderNodes(parseTemplate(template), data, undefined, graph);
}

/**
 * Paths the template reads outside any repeated row that have no value in
 * `data`. A placeholder inside a `cf:if` is only read when its value exists,
 * so it never shows up here. What is left is a binding that would print an
 * empty string on this page.
 */
export function unboundPaths(template: string, data: DataObject): string[] {
  const missing = new Set<string>();
  renderNodes(parseTemplate(template), data, missing);
  return [...missing].sort();
}

function truthy(value: DataValue | undefined): boolean {
  if (value === undefined || value === "" || value === false) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isAssetValue(value)) return value.src !== "";
  if (isHtml(value)) return value.html.trim() !== "";
  return true;
}

function fill(template: string, data: DataObject, track: Track): string {
  return template.replace(PLACEHOLDER, (_whole, raw: string, path: string, filters: string) => {
    const value = lookup(data, path);
    if (track && value === undefined) track.add(path);
    return stringify(value, filters.split("|").filter(Boolean), raw === "{");
  });
}

function formatDate(iso: string, style: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (style === "iso") return iso;
  if (style === "ymd") return date.toISOString().slice(0, 10);
  const options: Record<string, Intl.DateTimeFormatOptions> = {
    long: { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" },
    medium: { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" },
    short: { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" }
  };
  return new Intl.DateTimeFormat("en-US", options[style] ?? options.long).format(date);
}

export const DATE_STYLES = ["long", "medium", "short"] as const;

export function dateText(iso: string, style: string): string {
  return formatDate(iso, style);
}

function plain(value: DataValue | undefined, filters: readonly string[]): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "";
  if (isDate(value)) {
    const style = filters.find((item) => item.startsWith("date:"))?.slice(5) ?? "long";
    return formatDate(value.iso, style);
  }
  if (isHtml(value)) return value.text;
  if (isAssetValue(value)) return value.src;
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        plain(
          typeof item === "object" &&
            !Array.isArray(item) &&
            item !== null &&
            !isDate(item) &&
            !isHtml(item) &&
            !isAssetValue(item)
            ? label(item as DataObject)
            : item,
          filters
        )
      )
      .filter(Boolean)
      .join(", ");
  }
  return label(value);
}

function label(object: DataObject): string {
  for (const key of ["title", "name", "label", "headline"]) {
    const value = object[key];
    if (typeof value === "string") return value;
  }
  return "";
}

export function slugOf(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function stringify(value: DataValue | undefined, filters: readonly string[], raw: boolean): string {
  if (filters.includes("slug")) return escapeHtml(slugOf(plain(value, filters)));
  if (filters.includes("href")) return escapeAttr(safeHref(plain(value, filters)));
  if (filters.includes("json")) {
    return JSON.stringify(plain(value, filters)).slice(1, -1).replace(/</g, "\\u003c");
  }
  if (raw && isHtml(value)) return value.html;
  return escapeHtml(plain(value, filters));
}

function schemaFor(analysis: TypeAnalysis): string | null {
  if (!analysis.fields.date || !analysis.fields.title) return null;
  const optional = (path: string, key: string, value: string) =>
    `<!--cf:if ${path}-->,"${key}":"${value}"<!--cf:end-->`;
  const parts = [
    `"@context":"https://schema.org"`,
    `"@type":"${analysis.fields.body ? "Article" : "WebPage"}"`,
    `"headline":"{{cf.title|json}}"`
  ].join(",");
  const rest = [
    optional("date", "datePublished", "{{cf.date|date:iso|json}}"),
    analysis.fields.summary ? optional("summary", "description", "{{cf.summary|json}}") : ""
  ].join("");
  return `<script type="application/ld+json">{${parts}${rest}}</script>`;
}

/**
 * A plain page for a content type when no published page could be sampled:
 * no public pages at the URL pattern, a page that did not load, or sampling
 * turned off. It uses only the roles found in the content model.
 */
export function fallbackTemplate(analysis: TypeAnalysis, lang: string): string {
  const f = analysis.fields;
  const head: string[] = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>{{cf.title}}</title>"
  ];
  if (f.summary) {
    head.push('<meta name="description" content="{{cf.summary}}">');
    head.push('<meta property="og:description" content="{{cf.summary}}">');
  }
  head.push('<meta property="og:title" content="{{cf.title}}">');
  if (f.image)
    head.push(
      '<!--cf:if image--><meta property="og:image" content="{{cf.image.src}}"><!--cf:end-->'
    );
  const schema = schemaFor(analysis);
  if (schema) head.push(schema);
  const body: string[] = ["<h1>{{cf.title}}</h1>"];
  if (f.date) {
    body.push(
      '<!--cf:if date--><p><time datetime="{{cf.date|date:iso}}">{{cf.date|date:long}}</time></p><!--cf:end-->'
    );
  }
  if (f.summary) body.push('<!--cf:if summary--><p class="dek">{{cf.summary}}</p><!--cf:end-->');
  if (f.image) {
    body.push(
      '<!--cf:if image--><figure><img src="{{cf.image.src}}" alt="{{cf.image.alt}}" loading="lazy"></figure><!--cf:end-->'
    );
  }
  if (f.body) body.push("{{{cf.body}}}");
  if (analysis.details.length > 0) {
    const rows = analysis.details.map(
      (item) =>
        `<!--cf:if ${item.id}--><div><dt>${escapeHtml(item.name)}</dt><dd>{{cf.${item.id}${item.date ? "|date:long" : ""}}}</dd></div><!--cf:end-->`
    );
    body.push(`<dl class="cf-details">${rows.join("")}</dl>`);
  }
  for (const reference of analysis.references) {
    if (reference.fieldId === f.image) continue;
    if (reference.kind === "asset") {
      if (reference.many) {
        body.push(
          `<!--cf:each ${reference.fieldId}--><figure><img src="{{cf.item.src}}" alt="{{cf.item.alt}}" loading="lazy"></figure><!--cf:end-->`
        );
      }
      continue;
    }
    const name = analysis.fieldNames[reference.fieldId] ?? reference.fieldId;
    const heading = escapeHtml(name.includes(" ") ? name : humanize(name));
    body.push(
      `<!--cf:if ${reference.fieldId}--><section class="cf-references"><h2>${heading}</h2>{{{cf.${reference.fieldId}Html}}}</section><!--cf:end-->`
    );
  }
  return `<!doctype html>\n<html lang="${escapeHtml(lang)}">\n<head>\n${head.join("\n")}\n</head>\n<body>\n<main>\n<article>\n${body.join("\n")}\n</article>\n</main>\n</body>\n</html>\n`;
}

function humanize(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function areaMarker(area: DetectedArea): string {
  return `<div ${areaAttributes(area)}></div>`;
}
