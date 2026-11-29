import type { PageFacts } from "./types";

/**
 * Field-aware templates for collection items, archive pages, and any
 * markup a plugin renders from the content index.
 *
 * ```html
 * <h3><a href="{{url}}">{{title}}</a></h3>
 * {{#if image}}<img src="{{image}}" alt="{{image.alt}}" width="{{image.width}}">{{/if}}
 * {{#if author}}<p>By {{author}}</p>{{else}}<p>Staff</p>{{/if}}
 * <p>{{category}}{{#if series}} in {{series}}{{/if}}</p>
 * <ul>{{#each tags}}<li>{{this}}</li>{{/each}}</ul>
 * ```
 *
 * `{{name}}` is HTML-escaped. A name is a field, or a dotted path such as
 * `image.alt` or `taxonomy.category`. A list prints its entries joined with a
 * comma. `{{#if x}}` is true for text, a number above zero, `true`, and a list
 * with entries. `{{#unless x}}` is its opposite. `{{#each list}}` repeats its
 * body with `{{this}}`, `{{@index}}`, `{{@first}}`, and `{{@last}}`.
 */
export type FieldContext = Record<string, unknown>;

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

type Node =
  | { kind: "text"; text: string }
  | { kind: "var"; name: string; source: string }
  | { kind: "if"; name: string; negate: boolean; then: Node[]; otherwise: Node[] }
  | { kind: "each"; name: string; body: Node[] };

const TAG = /\{\{\{[^{}]*\}\}\}|\{\{\s*([^{}]*?)\s*\}\}/g;
const NAME = /^[A-Za-z_@][\w.@-]*$/;

export type RenderOptions = {
  /**
   * Leave a `{{name}}` that is not in the context as it is, instead of
   * dropping it. For templates another renderer fills in too.
   */
  lenient?: boolean;
};

export function renderFields(
  template: string,
  context: FieldContext,
  options: RenderOptions = {}
): string {
  const nodes = parse(template);
  return output(nodes, [context], options.lenient === true);
}

function parse(template: string): Node[] {
  const root: Node[] = [];
  const stack: Array<{ node: Node; list: Node[]; kind: "if" | "unless" | "each" }> = [];
  let list = root;
  let cursor = 0;
  for (const match of template.matchAll(TAG)) {
    if (match[1] === undefined) continue;
    const body = match[1];
    const start = match.index ?? 0;
    const isBlock = body.startsWith("#") || body.startsWith("/") || body === "else";
    if (!isBlock && !NAME.test(body)) continue;
    if (start > cursor) list.push({ kind: "text", text: template.slice(cursor, start) });
    cursor = start + match[0].length;
    if (body.startsWith("#if ") || body.startsWith("#unless ") || body.startsWith("#each ")) {
      const kind = body.startsWith("#each")
        ? "each"
        : body.startsWith("#unless")
          ? "unless"
          : "if";
      const name = body.slice(body.indexOf(" ") + 1).trim();
      if (!NAME.test(name)) throw new TemplateError(`Not a field name: ${match[0]}`);
      const node: Node =
        kind === "each"
          ? { kind: "each", name, body: [] }
          : { kind: "if", name, negate: kind === "unless", then: [], otherwise: [] };
      list.push(node);
      stack.push({ node, list, kind });
      list = node.kind === "each" ? node.body : node.then;
    } else if (body === "else") {
      const top = stack[stack.length - 1];
      if (!top || top.node.kind !== "if" || list === top.node.otherwise) {
        throw new TemplateError("{{else}} has no {{#if}}.");
      }
      list = top.node.otherwise;
    } else if (body === "/if" || body === "/unless" || body === "/each") {
      const top = stack.pop();
      const want = body.slice(1);
      if (!top || top.kind !== want) throw new TemplateError(`${match[0]} closes nothing.`);
      list = top.list;
    } else if (isBlock) {
      throw new TemplateError(`Unknown tag: ${match[0]}`);
    } else {
      list.push({ kind: "var", name: body, source: match[0] });
    }
  }
  if (stack.length > 0) {
    const open = stack[stack.length - 1]?.node;
    const kind = stack[stack.length - 1]?.kind;
    throw new TemplateError(
      `{{#${kind} ${open && "name" in open ? open.name : ""}}} is never closed.`
    );
  }
  if (cursor < template.length) root.push({ kind: "text", text: template.slice(cursor) });
  return root;
}

function output(nodes: Node[], scopes: FieldContext[], lenient: boolean): string {
  let out = "";
  for (const node of nodes) {
    if (node.kind === "text") out += node.text;
    else if (node.kind === "var") {
      const value = lookup(node.name, scopes);
      out += value === undefined && lenient ? node.source : escape(display(value));
    } else if (node.kind === "if") {
      const on = truthy(lookup(node.name, scopes)) !== node.negate;
      out += output(on ? node.then : node.otherwise, scopes, lenient);
    } else {
      const value = lookup(node.name, scopes);
      if (!Array.isArray(value)) continue;
      value.forEach((item, index) => {
        const frame: FieldContext = {
          this: item,
          "@index": index,
          "@first": index === 0,
          "@last": index === value.length - 1,
          ...(isRecord(item) ? item : {})
        };
        out += output(node.body, [frame, ...scopes], lenient);
      });
    }
  }
  return out;
}

function lookup(name: string, scopes: FieldContext[]): unknown {
  for (const scope of scopes) {
    const found = read(scope, name);
    if (found !== undefined) return found;
  }
  return undefined;
}

function read(scope: FieldContext, name: string): unknown {
  if (Object.hasOwn(scope, name)) return scope[name];
  const parts = name.split(".");
  for (let take = parts.length - 1; take >= 1; take -= 1) {
    const head = parts.slice(0, take).join(".");
    if (!Object.hasOwn(scope, head)) continue;
    let value: unknown = scope[head];
    for (const part of parts.slice(take)) {
      if (!isRecord(value) || !Object.hasOwn(value, part)) return undefined;
      value = value[part];
    }
    return value;
  }
  return undefined;
}

function isRecord(value: unknown): value is FieldContext {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "number") return value > 0;
  if (typeof value === "string") return value !== "";
  if (typeof value === "boolean") return value;
  return isRecord(value);
}

function display(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "";
  if (Array.isArray(value)) return value.map(display).filter(Boolean).join(", ");
  return "";
}

function escape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * The names a template can use for one index record. `extra` adds to them,
 * such as a collection's `position` and `slot`.
 */
export function factsContext(page: PageFacts, extra: FieldContext = {}): FieldContext {
  const context: FieldContext = {
    id: page.id,
    type: page.type,
    path: page.path,
    url: page.url,
    title: page.title,
    headline: page.title,
    description: page.description,
    date: page.date,
    author: page.author,
    section: page.section,
    image: page.image,
    "image.alt": page.imageAlt,
    "image.width": page.imageWidth || "",
    "image.height": page.imageHeight || "",
    tags: page.tags,
    category: page.taxonomy.category?.[0] ?? "",
    categories: page.taxonomy.category ?? [],
    series: page.taxonomy.series?.[0] ?? "",
    fields: page.fields
  };
  for (const [name, terms] of Object.entries(page.taxonomy)) context[`taxonomy.${name}`] = terms;
  return { ...context, ...extra };
}
