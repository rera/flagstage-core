import { decodeEntities, escapeHtml } from "./facts";
import { factsContext, renderFields, TemplateError } from "./fields";
import type { CollectionItem, CollectionSource, PageFacts, SiteIndex } from "./types";

/**
 * Collection blocks put lists of indexed pages inside any page, so a home
 * page or a hub can show several different lists.
 *
 * ```html
 * <!--#collection name="latest" -->
 * <li><a href="{{url}}">{{title}}</a></li>
 * <!--#collection /-->
 *
 * <!--#collection where="type=article,category=news" sort="-date" limit="3"
 *                 template="_templates/card.html" /-->
 * ```
 *
 * A block with a body uses it as the template for one item. Without a body,
 * `template` names a file under `_templates/`. Without either, a plain list is
 * written. `.flagstage/collections.json` names collections whose attributes
 * the blocks that use them start from:
 *
 * ```json
 * { "version": 1, "collections": { "latest": { "where": "type=article", "limit": 6 } } }
 * ```
 *
 * Attributes: `name`, `source` (default `index`), `where`, `type`, `sort`
 * (`-date` by default, or `date`, `title`, `path`), `limit` (10 by default),
 * `exclude="self"`, and `template`. A plugin's source reads any others.
 */
export const COLLECTIONS_PATH = ".flagstage/collections.json";
export const COLLECTION_MARK = "<!--#collection";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 500;
const NAME = /^[a-z][a-z0-9-]*$/;
const SORTS = new Set(["date", "title", "path"]);

export class CollectionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CollectionsError";
  }
}

export type CollectionDefinition = Record<string, string>;

export type CollectionsFile = {
  version: 1;
  collections: Record<string, CollectionDefinition>;
};

/** Read `.flagstage/collections.json`. Null when the site has none. */
export function parseCollectionsFile(text: string | null): CollectionsFile | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new CollectionsError(`${COLLECTIONS_PATH} is not valid JSON.`);
  }
  if (!isRecord(parsed)) throw new CollectionsError(`${COLLECTIONS_PATH} must be an object.`);
  if (parsed.version !== undefined && parsed.version !== 1) {
    throw new CollectionsError(`${COLLECTIONS_PATH} has an unknown version.`);
  }
  const collections: Record<string, CollectionDefinition> = {};
  const entries = parsed.collections ?? {};
  if (!isRecord(entries))
    throw new CollectionsError(`${COLLECTIONS_PATH} collections must be an object.`);
  for (const [name, value] of Object.entries(entries)) {
    if (!NAME.test(name)) {
      throw new CollectionsError(
        `Collection name "${name}" is lowercase letters, digits, and dashes.`
      );
    }
    if (!isRecord(value)) throw new CollectionsError(`Collection "${name}" must be an object.`);
    const definition: CollectionDefinition = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
        definition[key] = String(item);
      } else {
        throw new CollectionsError(`Collection "${name}" ${key} must be text or a number.`);
      }
    }
    collections[name] = definition;
  }
  return { version: 1, collections };
}

export function serializeCollectionsFile(file: CollectionsFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** True when a page's HTML has a collection block to render. */
export function hasCollections(html: string): boolean {
  return html.includes(COLLECTION_MARK);
}

type Token = {
  kind: "open" | "self" | "close";
  attrs: Record<string, string>;
  start: number;
  end: number;
};

const ATTRIBUTE = /^\s*([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/;

function tokens(html: string): Token[] {
  const found: Token[] = [];
  let cursor = 0;
  for (;;) {
    const start = html.indexOf(COLLECTION_MARK, cursor);
    if (start < 0) break;
    let at = start + COLLECTION_MARK.length;
    if (html[at] !== undefined && !/\s/.test(html[at] ?? "") && !html.startsWith("-->", at)) {
      throw new CollectionsError(`Unrecognized collection block near "${snippet(html, start)}".`);
    }
    const attrs: Record<string, string> = {};
    let kind: Token["kind"] | null = null;
    while (kind === null) {
      const rest = html.slice(at);
      const space = /^\s*/.exec(rest)?.[0].length ?? 0;
      const here = at + space;
      if (html.startsWith("/-->", here)) {
        kind = Object.keys(attrs).length === 0 ? "close" : "self";
        at = here + "/-->".length;
      } else if (html.startsWith("-->", here)) {
        kind = "open";
        at = here + "-->".length;
      } else {
        const match = ATTRIBUTE.exec(rest);
        const name = match?.[1]?.toLowerCase();
        if (!match || !name) {
          throw new CollectionsError(
            `Unrecognized collection block near "${snippet(html, start)}".`
          );
        }
        if (Object.hasOwn(attrs, name)) {
          throw new CollectionsError(`Collection block repeats "${name}".`);
        }
        attrs[name] = decodeEntities(match[2] ?? match[3] ?? "");
        at += match[0].length;
      }
    }
    found.push({ kind, attrs, start, end: at });
    cursor = at;
  }
  return found;
}

function snippet(html: string, start: number): string {
  return html.slice(start, start + 60).replace(/\s+/g, " ");
}

type Block = { attrs: Record<string, string>; start: number; end: number; body: string | null };

function blocks(html: string): Block[] {
  const list: Block[] = [];
  let open: Token | null = null;
  for (const token of tokens(html)) {
    if (token.kind === "self") {
      if (open) throw new CollectionsError("A collection block is opened inside another.");
      list.push({ attrs: token.attrs, start: token.start, end: token.end, body: null });
    } else if (token.kind === "open") {
      if (open) throw new CollectionsError("A collection block is opened inside another.");
      open = token;
    } else {
      if (!open) throw new CollectionsError("A <!--#collection /--> closes no block.");
      list.push({
        attrs: open.attrs,
        start: open.start,
        end: token.end,
        body: html.slice(open.end, token.start)
      });
      open = null;
    }
  }
  if (open) throw new CollectionsError("A collection block is never closed.");
  return list;
}

export type RenderCollectionsOptions = {
  config: CollectionsFile | null;
  index: SiteIndex;
  /** Item sources by name, from the plugins that are on. */
  sources: Readonly<Record<string, CollectionSource>>;
  readFile(path: string): string | null;
};

/**
 * Replace every collection block in a page. `path` is the page's output path,
 * and tells a source which page it is rendering for.
 */
export function renderCollections(
  html: string,
  path: string,
  options: RenderCollectionsOptions
): string {
  if (!hasCollections(html)) return html;
  const page = options.index.pages.find((candidate) => candidate.path === path) ?? null;
  let out = "";
  let cursor = 0;
  try {
    for (const block of blocks(html)) {
      out += html.slice(cursor, block.start);
      out += renderBlock(block, page, options);
      cursor = block.end;
    }
  } catch (error) {
    if (error instanceof CollectionsError) {
      throw new CollectionsError(`${error.message} (in ${path})`);
    }
    throw error;
  }
  return out + html.slice(cursor);
}

function renderBlock(
  block: Block,
  page: PageFacts | null,
  options: RenderCollectionsOptions
): string {
  const name = block.attrs.name ?? "";
  if (name !== "" && !NAME.test(name)) {
    throw new CollectionsError(
      `Collection name "${name}" is lowercase letters, digits, and dashes.`
    );
  }
  const definitions = options.config?.collections;
  const defined =
    name !== "" && definitions && Object.hasOwn(definitions, name) ? definitions[name] : undefined;
  if (name !== "" && !defined) {
    throw new CollectionsError(`Collection "${name}" is not in ${COLLECTIONS_PATH}.`);
  }
  const args = { ...defined, ...block.attrs };
  const sourceName = args.source ?? "index";
  const limit = limitOf(args.limit, name);
  let items: CollectionItem[];
  if (sourceName === "index") {
    items = selectFromIndex(options.index, args, page).map((item) => ({ page: item }));
  } else {
    const source = Object.hasOwn(options.sources, sourceName)
      ? options.sources[sourceName]
      : undefined;
    if (!source) {
      throw new CollectionsError(
        `A collection block asks for source "${sourceName}", and no plugin that is on provides it.`
      );
    }
    items = source({ page, index: options.index, args });
  }
  items = items.slice(0, limit);
  const template = itemTemplate(block, args, options.readFile);
  if (items.length === 0) return "";
  const label = name || sourceName;
  const rows = items
    .map((item, position) =>
      render(
        template.text,
        factsContext(item.page, {
          position: position + 1,
          count: items.length,
          collection: label,
          slot: item.slot ?? "",
          ...(item.slot ? { [`slot.${item.slot}`]: true } : {})
        }),
        label
      )
    )
    .join("");
  return template.wrap
    ? `<ul class="flagstage-collection" data-collection="${escapeHtml(label)}">\n${rows}</ul>`
    : rows;
}

function render(template: string, context: Record<string, unknown>, label: string): string {
  try {
    return renderFields(template, context);
  } catch (error) {
    if (error instanceof TemplateError) {
      throw new CollectionsError(`Collection "${label}" template: ${error.message}`);
    }
    throw error;
  }
}

const DEFAULT_ITEM = '<li><a href="{{url}}">{{title}}</a></li>\n';

function itemTemplate(
  block: Block,
  args: Record<string, string>,
  readFile: (path: string) => string | null
): { text: string; wrap: boolean } {
  if (block.body !== null && block.body.trim() !== "") {
    return { text: block.body.replace(/^\r?\n/, ""), wrap: false };
  }
  const path = args.template;
  if (path === undefined || path === "") return { text: DEFAULT_ITEM, wrap: true };
  const parts = path.split("/");
  if (
    parts[0] !== "_templates" ||
    parts.length < 2 ||
    path.includes("\\") ||
    path.includes("\0") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new CollectionsError(`Collection template "${path}" must be a file under _templates/.`);
  }
  const text = readFile(path);
  if (text === null) throw new CollectionsError(`Collection template "${path}" does not exist.`);
  return { text, wrap: false };
}

function limitOf(value: string | undefined, name: string): number {
  if (value === undefined || value === "") return DEFAULT_LIMIT;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new CollectionsError(`Collection "${name}" limit must be a whole number above zero.`);
  }
  return Math.min(limit, MAX_LIMIT);
}

/** The `index` source: filter, sort, and leave out the page itself when asked. */
export function selectFromIndex(
  index: SiteIndex,
  args: Record<string, string>,
  page: PageFacts | null
): PageFacts[] {
  const filters = parseWhere(args.where, args.type);
  const sort = args.sort ?? "-date";
  const descending = sort.startsWith("-");
  const field = descending ? sort.slice(1) : sort;
  if (!SORTS.has(field)) {
    throw new CollectionsError(
      `Collection sort "${sort}" is date, title, or path, with - for descending.`
    );
  }
  const exclude = args.exclude ?? "";
  if (exclude !== "" && exclude !== "self") {
    throw new CollectionsError(`Collection exclude "${exclude}" can only be self.`);
  }
  const picked = index.pages.filter(
    (candidate) =>
      !(exclude === "self" && page && candidate.path === page.path) &&
      filters.every(([key, wanted]) => matches(candidate, key, wanted))
  );
  return sortPages(picked, field as "date" | "title" | "path", descending);
}

function parseWhere(
  where: string | undefined,
  type: string | undefined
): Array<[string, string[]]> {
  const filters: Array<[string, string[]]> = [];
  if (type) filters.push(["type", type.split("|").map(slugify)]);
  for (const part of (where ?? "").split(",")) {
    const text = part.trim();
    if (text === "") continue;
    const at = text.indexOf("=");
    if (at < 1) throw new CollectionsError(`Collection where "${text}" needs key=value.`);
    const key = text.slice(0, at).trim();
    filters.push([
      key,
      text
        .slice(at + 1)
        .split("|")
        .map(slugify)
    ]);
  }
  return filters;
}

function matches(page: PageFacts, key: string, wanted: string[]): boolean {
  let have: string[];
  if (key === "type") have = [page.type];
  else if (key === "author") have = page.author.split(",");
  else if (key === "section") have = [page.section];
  else if (key === "id") have = [page.id];
  else have = page.taxonomy[key] ?? [];
  return have.some((term) => term.trim() !== "" && wanted.includes(slugify(term)));
}

function sortPages(
  pages: PageFacts[],
  field: "date" | "title" | "path",
  descending: boolean
): PageFacts[] {
  const time = (page: PageFacts): number | null => {
    const parsed = Date.parse(page.date);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const direction = descending ? -1 : 1;
  return [...pages].sort((a, b) => {
    if (field === "date") {
      const left = time(a);
      const right = time(b);
      if (left === null && right !== null) return 1;
      if (right === null && left !== null) return -1;
      if (left !== null && right !== null && left !== right) return (left - right) * direction;
    } else {
      const left = field === "title" ? a.title.toLowerCase() : a.path;
      const right = field === "title" ? b.title.toLowerCase() : b.path;
      if (left !== right) return (left < right ? -1 : 1) * direction;
    }
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
}

/** A term as it is compared and put in an address: lowercase, accents dropped, dashes between words. */
export function slugify(value: string): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "untitled";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
