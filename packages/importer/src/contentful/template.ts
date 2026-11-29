import { areaAttributes, type DetectedArea } from "./areas";
import { isAssetValue, isDate, isHtml, lookup, type DataObject, type DataValue } from "./data";
import { escapeHtml } from "./env";
import type { TypeAnalysis } from "./model";

/**
 * The template language.
 *
 * A template is the HTML of a real published page with the entry's values
 * replaced by placeholders. It is plain HTML so a person or the editing agent
 * can change it.
 *
 *   {{cf.title}}             the value, HTML-escaped
 *   {{{cf.body}}}            rendered HTML, not escaped
 *   {{cf.date|date:long}}    a date: iso, ymd, long, medium, or short
 *   {{cf.title|json}}        a JSON string body, for application/ld+json
 *   <!--cf:if image-->…<!--cf:end-->            only when the value exists
 *   <!--cf:each tags-->…{{cf.item.label}}…<!--cf:end-->   once per list item
 *
 * A path is a field ID (`headline`), a field of a linked entry
 * (`author.name`), or a role alias (`title`, `summary`, `body`, `image`,
 * `date`, `url`).
 */

const PLACEHOLDER = /\{\{(\{?)cf\.([A-Za-z0-9_.]+)((?:\|[a-z]+(?::[a-z]+)?)*)\}\}\}?/g;
const BLOCK = /<!--cf:(each|if) ([A-Za-z0-9_.]+)-->|<!--cf:end-->/g;

export function renderTemplate(template: string, data: DataObject): string {
  let out = "";
  let cursor = 0;
  for (;;) {
    const open = nextOpen(template, cursor);
    if (!open) break;
    out += fill(template.slice(cursor, open.index), data);
    const close = findEnd(template, open.index + open.length);
    if (close === -1) {
      cursor = open.index;
      break;
    }
    const inner = template.slice(open.index + open.length, close);
    const value = lookup(data, open.path);
    if (open.kind === "if") {
      if (truthy(value)) out += renderTemplate(inner, data);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        out += renderTemplate(inner, { ...data, item: item as DataValue });
      }
    }
    cursor = close + "<!--cf:end-->".length;
  }
  return out + fill(template.slice(cursor), data);
}

function nextOpen(
  template: string,
  from: number
): { index: number; length: number; kind: "each" | "if"; path: string } | null {
  const re = /<!--cf:(each|if) ([A-Za-z0-9_.]+)-->/g;
  re.lastIndex = from;
  const match = re.exec(template);
  if (!match) return null;
  return {
    index: match.index,
    length: match[0].length,
    kind: match[1] === "each" ? "each" : "if",
    path: match[2] ?? ""
  };
}

function findEnd(template: string, from: number): number {
  const re = new RegExp(BLOCK.source, "g");
  re.lastIndex = from;
  let depth = 1;
  for (;;) {
    const match = re.exec(template);
    if (!match) return -1;
    if (match[0] === "<!--cf:end-->") {
      depth -= 1;
      if (depth === 0) return match.index;
    } else {
      depth += 1;
    }
  }
}

function truthy(value: DataValue | undefined): boolean {
  if (value === undefined || value === "" || value === false) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isAssetValue(value)) return value.src !== "";
  if (isHtml(value)) return value.html.trim() !== "";
  return true;
}

function fill(template: string, data: DataObject): string {
  return template.replace(PLACEHOLDER, (_whole, raw: string, path: string, filters: string) => {
    const value = lookup(data, path);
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
  if (filters.includes("json")) {
    return JSON.stringify(plain(value, filters)).slice(1, -1).replace(/</g, "\\u003c");
  }
  if (raw) {
    if (isHtml(value)) return value.html;
    return plain(value, filters);
  }
  return escapeHtml(plain(value, filters));
}

function schemaFor(analysis: TypeAnalysis): string | null {
  if (!analysis.fields.date || !analysis.fields.title) return null;
  const parts = [
    `"@context":"https://schema.org"`,
    `"@type":"${analysis.fields.body ? "Article" : "WebPage"}"`,
    `"headline":"{{cf.title|json}}"`,
    `"datePublished":"{{cf.date|date:iso|json}}"`
  ];
  if (analysis.fields.summary) parts.push(`"description":"{{cf.summary|json}}"`);
  return `<script type="application/ld+json">{${parts.join(",")}}</script>`;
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
  return `<!doctype html>\n<html lang="${escapeHtml(lang)}">\n<head>\n${head.join("\n")}\n</head>\n<body>\n<main>\n<article>\n${body.join("\n")}\n</article>\n</main>\n</body>\n</html>\n`;
}

export function areaMarker(area: DetectedArea): string {
  return `<div ${areaAttributes(area)}></div>`;
}
