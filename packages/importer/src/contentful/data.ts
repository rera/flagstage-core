import type { ContentTypeField } from "./types";
import { absoluteFileUrl } from "./assets";
import type { RenderEnv } from "./env";
import { isLink, type Resolved } from "./locale";
import { renderEmbeddedEntry } from "./embeds";
import { decodeEntities } from "./html";
import { isRichText, renderRichText, richTextToText } from "./richtext";

/**
 * The values a page can show, as a tree of plain data. Template placeholders
 * (`{{cf.title}}`, `{{cf.author.name}}`) read this tree. The same tree is what
 * template derivation searches sampled pages for, so a placeholder is only
 * created where a real value was seen on a real page.
 */

export type DateValue = { iso: string };
/**
 * Rendered HTML and its plain text. `text` is the rich text's own words. `full` is everything the
 * rendered HTML says, embedded entries included, which is what a sampled page shows.
 */
export type HtmlValue = { html: string; text: string; full?: string };
export type AssetValue = {
  src: string;
  alt: string;
  title: string;
  description: string;
  width: number | "";
  height: number | "";
  remote: string;
  assetId: string;
};
export type DataValue =
  string | number | boolean | DateValue | HtmlValue | AssetValue | DataObject | DataValue[];
export type DataObject = { [key: string]: DataValue };

const MAX_DEPTH = 2;
const SKIP = new Set(["contentType", "createdAt", "updatedAt"]);

export function isDate(value: unknown): value is DateValue {
  return (
    !!value &&
    typeof value === "object" &&
    "iso" in value &&
    typeof (value as DateValue).iso === "string"
  );
}
export function isHtml(value: unknown): value is HtmlValue {
  return (
    !!value &&
    typeof value === "object" &&
    "html" in value &&
    typeof (value as HtmlValue).html === "string"
  );
}
export function isAssetValue(value: unknown): value is AssetValue {
  return !!value && typeof value === "object" && "assetId" in value;
}

const ISO = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

export type FieldTypes = Map<string, Map<string, ContentTypeField>>;

export function fieldTypesOf(
  types: Iterable<{ id: string; fields: ContentTypeField[] }>
): FieldTypes {
  const out: FieldTypes = new Map();
  for (const type of types)
    out.set(type.id, new Map(type.fields.map((field) => [field.id, field])));
  return out;
}

// A template may use a link as data, as an HTML embed, or neither.
function lazy(
  data: DataObject | DataValue[],
  key: string | number,
  get: () => DataValue | undefined
) {
  Object.defineProperty(data, key, {
    enumerable: true,
    configurable: true,
    get() {
      const value = get();
      Object.defineProperty(data, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: true
      });
      return value;
    }
  });
}

/** Builds the data for one entry. Linked entries are included two levels deep. */
export function buildData(
  entry: Resolved,
  env: RenderEnv,
  fieldTypes: FieldTypes,
  depth = 0
): DataObject {
  const data: DataObject = {};
  const defs = fieldTypes.get(entry.type);
  for (const [key, value] of Object.entries(entry.fields)) {
    lazy(data, key, () => convert(value, defs?.get(key), env, fieldTypes, depth));
  }
  for (const [key, value] of Object.entries(entry.fields)) {
    if (Array.isArray(value)) {
      const links = value.filter(isLink).filter((item) => item.sys.linkType === "Entry");
      if (!links.length) continue;
      lazy(data, key + "Html", () => {
        const html: string[] = [];
        for (const item of links) {
          const target = env.graph.entry(item.sys.id);
          if (target) html.push(renderEmbeddedEntry(target, env, "block"));
        }
        return { html: html.join("\n"), text: "" };
      });
    } else if (depth === 0 && isLink(value) && value.sys.linkType === "Entry") {
      lazy(data, key + "Html", () => {
        const target = env.graph.entry(value.sys.id);
        return target ? { html: renderEmbeddedEntry(target, env, "block"), text: "" } : undefined;
      });
    }
  }
  const url = env.pages.href(entry.id);
  if (url) lazy(data, "url", () => url);
  const analysis = env.model.types.get(entry.type);
  if (analysis) {
    for (const [role, id] of Object.entries(analysis.fields)) {
      if (id && !(role in data) && id in data) lazy(data, role, () => data[id]);
    }
    const iso = entry.createdAt;
    if (!("date" in data) && iso) data.date = { iso };
  }
  return data;
}

function convert(
  value: unknown,
  def: ContentTypeField | undefined,
  env: RenderEnv,
  fieldTypes: FieldTypes,
  depth: number
): DataValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    if (def?.type === "Date" || (!def && ISO.test(value))) return { iso: value };
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (isRichText(value)) {
    if (depth > 0) return { html: "", text: richTextToText(value) };
    const html = renderRichText(value, env);
    return { html, text: richTextToText(value), full: textOfHtml(html) };
  }
  if (isLink(value)) return link(value, env, fieldTypes, depth);
  if (Array.isArray(value)) {
    // A limited loop only reads its first rows. Use the staged index to
    // omit unpublished links without decoding every list member.
    const records = env.graph.records;
    if (
      records &&
      depth < MAX_DEPTH &&
      value.every((item) => isLink(item) && item.sys.linkType === "Entry")
    ) {
      const items: DataValue[] = [];
      for (const item of value) {
        if (!records.entries.has(item.sys.id)) continue;
        lazy(items, items.length, () => link(item, env, fieldTypes, depth));
      }
      return items;
    }
    const items = value
      .map((item) => convert(item, undefined, env, fieldTypes, depth))
      .filter((item): item is DataValue => item !== undefined);
    return items;
  }
  if (typeof value === "object") {
    const out: DataObject = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      const converted = convert(inner, undefined, env, fieldTypes, depth);
      if (converted !== undefined) out[key] = converted;
    }
    return out;
  }
  return undefined;
}

function link(
  value: { sys: { linkType: string; id: string } },
  env: RenderEnv,
  fieldTypes: FieldTypes,
  depth: number
): DataValue | undefined {
  if (value.sys.linkType === "Asset") {
    const asset = env.graph.asset(value.sys.id);
    if (!asset) return undefined;
    const known = env.assets.peek(asset.id);
    const remote = absoluteFileUrl(asset.file);
    if (!known || !remote) return undefined;
    const image = asset.file?.details?.image;
    const built = {
      src: known,
      alt: asset.description || asset.title,
      title: asset.title,
      description: asset.description,
      width: image?.width ?? "",
      height: image?.height ?? "",
      remote,
      assetId: asset.id
    };
    // The file is only copied into the site when a page actually reads `src`.
    Object.defineProperty(built, "src", {
      enumerable: true,
      get: () => env.assets.url(asset.id) ?? ""
    });
    return built;
  }
  if (depth >= MAX_DEPTH) return undefined;
  const target = env.graph.entry(value.sys.id);
  if (!target) return undefined;
  const built = buildData(target, env, fieldTypes, depth + 1);
  if (env.model.types.get(target.type)?.role !== "page") return built;
  // Another page's own content (its tags, its source line) is not shown here. Only how to link to it.
  const out: DataObject = {};
  for (const key of ["title", "summary", "image", "date", "slug", "url"]) {
    if (key in built) lazy(out, key, () => built[key]);
  }
  return out;
}

function textOfHtml(html: string): string {
  return decodeEntities(
    html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Looks up a dotted path such as `author.name`. A list yields its items joined with a comma. */
export function lookup(data: DataObject | undefined, path: string): DataValue | undefined {
  if (!data) return undefined;
  let current: DataValue | undefined = data;
  for (const part of path.split(".")) {
    if (Array.isArray(current)) {
      const joined: DataValue[] = current
        .map((item): DataValue | undefined => lookup(item as DataObject, part))
        .filter((item): item is DataValue => item !== undefined);
      current = joined.length > 0 ? joined : undefined;
    } else if (current && typeof current === "object" && !isDate(current) && !isHtml(current)) {
      current = (current as DataObject)[part];
    } else {
      return undefined;
    }
    if (current === undefined) return undefined;
  }
  return current;
}

export type Candidate = {
  /** Dotted path to the value. For a list item, the path inside the item. */
  path: string;
  kind: "text" | "date" | "asset" | "html";
  text: string;
  /** For html: everything the rendered HTML says, embedded entries included. Its length bounds how much of a page can be the block. */
  full?: string;
  iso?: string;
  assetId?: string;
  remote?: string;
  /** Set for values inside a list. `list` is the path to the list. */
  item?: { list: string; index: number };
};

/** Every value on the page worth looking for in a sampled page. */
export function candidatesOf(data: DataObject): Candidate[] {
  const out: Candidate[] = [];
  const visit = (value: DataValue, path: string, item: Candidate["item"], inList: boolean) => {
    if (value === undefined) return;
    const key = path.split(".").pop() ?? "";
    if (SKIP.has(key) && path.includes(".")) return;
    if (path === "url") return;
    if (typeof value === "string") {
      if (key === "contentType") return;
      out.push({ path, kind: "text", text: value, ...(item ? { item } : {}) });
    } else if (typeof value === "number") {
      out.push({ path, kind: "text", text: String(value), ...(item ? { item } : {}) });
    } else if (typeof value === "boolean") {
      return;
    } else if (Array.isArray(value)) {
      if (inList) return;
      const texts: string[] = [];
      value.forEach((entry, index) => {
        const base = { list: path, index };
        if (typeof entry === "string" || typeof entry === "number") {
          out.push({ path: "item", kind: "text", text: String(entry), item: base });
          texts.push(String(entry));
        } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          visitObject(entry as DataObject, "item", base, true);
          const label = firstLabel(entry as DataObject);
          if (label) texts.push(label);
        }
      });
      if (texts.length > 1) out.push({ path, kind: "text", text: texts.join(", ") });
    } else if (isDate(value)) {
      out.push({ path, kind: "date", text: value.iso, iso: value.iso, ...(item ? { item } : {}) });
    } else if (isHtml(value)) {
      out.push({
        path,
        kind: "html",
        text: value.text,
        ...(value.full ? { full: value.full } : {})
      });
    } else if (isAssetValue(value)) {
      out.push({
        path,
        kind: "asset",
        text: value.remote,
        assetId: value.assetId,
        remote: value.remote,
        ...(item ? { item } : {})
      });
      for (const sub of ["alt", "title", "description"] as const) {
        const text = value[sub];
        if (text)
          out.push({ path: `${path}.${sub}`, kind: "text", text, ...(item ? { item } : {}) });
      }
    } else {
      visitObject(value, path, item, inList);
    }
  };
  const visitObject = (
    object: DataObject,
    prefix: string,
    item: Candidate["item"],
    inList: boolean
  ) => {
    for (const [key, inner] of Object.entries(object)) {
      visit(inner, prefix ? `${prefix}.${key}` : key, item, inList);
    }
  };
  visitObject(data, "", undefined, false);
  return preferAliases(out);
}

const ALIASES = new Set(["title", "summary", "body", "image", "date", "slug"]);

/** One value can sit in a field and in its role alias. Keep the alias so templates read the same across types. */
function preferAliases(candidates: Candidate[]): Candidate[] {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    if (candidate.item) continue;
    const key = `${candidate.kind}|${candidate.assetId ?? candidate.text}|${candidate.path.split(".").slice(1).join(".")}`;
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }
  const drop = new Set<Candidate>();
  for (const group of groups.values()) {
    const keep = group.find((candidate) => ALIASES.has(candidate.path.split(".")[0] ?? ""));
    if (!keep) continue;
    for (const candidate of group) if (candidate !== keep) drop.add(candidate);
  }
  return candidates.filter((candidate) => !drop.has(candidate));
}

function firstLabel(object: DataObject): string {
  for (const key of ["title", "name", "label", "headline"]) {
    const value = object[key];
    if (typeof value === "string") return value;
  }
  return "";
}
