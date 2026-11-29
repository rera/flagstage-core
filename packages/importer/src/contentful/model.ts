import type { ContentRole, ContentfulConfig } from "./config";
import type { ContentType, ContentTypeField } from "./types";

/**
 * Reads the content model (Content Types API) and decides, for each type,
 * what it becomes in Flagstage. Nothing here names a customer's types: the
 * decision comes from field ids, field types, and validations. A person can
 * override any of it in the settings (`contentTypes.<id>`).
 *
 * This module only analyses. It does not fetch entries or render anything.
 */

export type FieldKind = "slug" | "title" | "summary" | "body" | "image" | "date";

export type Reference = {
  fieldId: string;
  kind: "entry" | "asset";
  many: boolean;
  /** Content type IDs the field accepts, from its `linkContentType` validation. Empty means any. */
  targets: string[];
};

export type TypeAnalysis = {
  id: string;
  name: string;
  role: ContentRole;
  roleSource: "config" | "inferred";
  /** One plain sentence on why the role was chosen. Shown in the dry run. */
  reason: string;
  fields: Partial<Record<FieldKind, string>>;
  references: Reference[];
  richTextFields: string[];
  /** Plain fields no role covers, such as a venue or a price. A generated template lists them. */
  details: Array<{ id: string; name: string; date: boolean }>;
  /** Field IDs to the names the content model gives them. */
  fieldNames: Record<string, string>;
  urlPattern: string | undefined;
  warnings: string[];
};

const SLUG_IDS = ["slug", "permalink", "path", "route", "url"];
const TITLE_IDS = ["title", "headline", "pagetitle", "name", "label", "heading"];
const SUMMARY_IDS = [
  "summary",
  "metadescription",
  "description",
  "excerpt",
  "dek",
  "teaser",
  "subtitle",
  "pagedescription"
];
const BODY_IDS = ["body", "content", "text", "article", "bodytext"];
const IMAGE_IDS = ["image", "heroimage", "hero", "photo", "picture", "thumbnail", "metaimage"];
const DATE_IDS = ["publishdateoverride", "publishdate", "publisheddate", "date", "startdate"];

const PAGE_NAME = /page$/i;
const ELEMENT_NAME =
  /(nav|menu|footer|header|alert|banner|promo|cta|embed|widget|callout|quote|table|accordion|tab|card|testimonial|section|form|cookie|hero)/i;

function lower(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function byName(
  fields: ContentTypeField[],
  ids: readonly string[],
  accept: (field: ContentTypeField) => boolean
): ContentTypeField | undefined {
  for (const id of ids) {
    const found = fields.find((field) => lower(field.id) === id && accept(field));
    if (found) return found;
  }
  return undefined;
}

const isText = (field: ContentTypeField) => field.type === "Symbol" || field.type === "Text";
const isAssetLink = (field: ContentTypeField) =>
  field.type === "Link" && field.linkType === "Asset";

export function kebab(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

export function referencesOf(fields: ContentTypeField[]): Reference[] {
  const out: Reference[] = [];
  for (const field of fields) {
    if (field.omitted || field.disabled) continue;
    if (field.type === "Link" && field.linkType) {
      out.push({
        fieldId: field.id,
        kind: field.linkType === "Asset" ? "asset" : "entry",
        many: false,
        targets: field.validations?.flatMap((rule) => rule.linkContentType ?? []) ?? []
      });
    } else if (field.type === "Array" && field.items?.type === "Link" && field.items.linkType) {
      out.push({
        fieldId: field.id,
        kind: field.items.linkType === "Asset" ? "asset" : "entry",
        many: true,
        targets: field.items.validations?.flatMap((rule) => rule.linkContentType ?? []) ?? []
      });
    }
  }
  return out;
}

export function analyzeType(type: ContentType, config: ContentfulConfig): TypeAnalysis {
  const fields = type.fields.filter((field) => !field.omitted && !field.disabled);
  const own = config.contentTypes[type.sys.id];
  const chosen = own?.fields ?? {};
  const exists = (id: string | undefined) =>
    id !== undefined && fields.some((field) => field.id === id) ? id : undefined;

  const slug =
    exists(chosen.slug) ?? byName(fields, SLUG_IDS, (field) => field.type === "Symbol")?.id;
  const displayField = fields.find((field) => field.id === type.displayField && isText(field));
  const title = exists(chosen.title) ?? byName(fields, TITLE_IDS, isText)?.id ?? displayField?.id;
  const summary = exists(chosen.summary) ?? byName(fields, SUMMARY_IDS, isText)?.id;
  const richTextFields = fields
    .filter((field) => field.type === "RichText")
    .map((field) => field.id);
  const body =
    exists(chosen.body) ??
    byName(fields, BODY_IDS, (field) => field.type === "RichText")?.id ??
    richTextFields[0] ??
    byName(fields, BODY_IDS, (field) => field.type === "Text")?.id;
  const image =
    exists(chosen.image) ??
    byName(fields, IMAGE_IDS, isAssetLink)?.id ??
    fields.find(isAssetLink)?.id;
  const date =
    exists(chosen.date) ?? byName(fields, DATE_IDS, (field) => field.type === "Date")?.id;

  const detected: TypeAnalysis["fields"] = {};
  if (slug) detected.slug = slug;
  if (title) detected.title = title;
  if (summary) detected.summary = summary;
  if (body) detected.body = body;
  if (image) detected.image = image;
  if (date) detected.date = date;

  let role: ContentRole;
  let reason: string;
  const roleSource: TypeAnalysis["roleSource"] = own?.role ? "config" : "inferred";
  if (own?.role) {
    role = own.role;
    reason = "Set in the import settings.";
  } else if (PAGE_NAME.test(type.sys.id)) {
    role = "page";
    reason = "The type's ID ends in Page.";
  } else if (ELEMENT_NAME.test(type.sys.id)) {
    role = "element";
    reason = "The type's name describes a reusable block, so it is rendered as one.";
  } else if (slug && title) {
    role = "page";
    reason = `It has a slug (${slug}) and a title (${title}), so each entry is a page.`;
  } else {
    role = "data";
    reason = "It has no slug and is not a page type, so it is kept as data that pages link to.";
  }

  const warnings: string[] = [];
  const pattern = own?.urlPattern?.trim() || undefined;
  let urlPattern = pattern;
  if (role === "page" && !urlPattern) {
    urlPattern = slug ? `/${kebab(type.sys.id)}/{${slug}}` : `/${kebab(type.sys.id)}`;
    warnings.push(
      `No URL pattern is set. Using ${urlPattern}. Set one if the published pages live somewhere else.`
    );
  }
  if (role === "page" && !title) {
    warnings.push("This page type has no title field, so pages are titled from their URL.");
  }

  const covered = new Set(Object.values(detected));
  const details = fields
    .filter(
      (field) =>
        !covered.has(field.id) &&
        ["Symbol", "Text", "Integer", "Number", "Date"].includes(field.type) &&
        !SLUG_IDS.includes(lower(field.id)) &&
        !/^(route|slug|path|url)\d*$/i.test(field.id)
    )
    .map((field) => ({ id: field.id, name: field.name || field.id, date: field.type === "Date" }));

  return {
    id: type.sys.id,
    name: type.name,
    role,
    roleSource,
    reason,
    fields: detected,
    references: referencesOf(fields),
    richTextFields,
    details,
    fieldNames: Object.fromEntries(fields.map((field) => [field.id, field.name || field.id])),
    urlPattern,
    warnings
  };
}

export type ModelAnalysis = {
  types: Map<string, TypeAnalysis>;
  /** Content type IDs that will be imported, in a stable order. */
  included: string[];
  /** Config keys that do not name a content type in the space. */
  unknown: string[];
};

/**
 * Which types are imported. With no `contentTypes` configured every page type
 * is. Once any type is listed, only listed types with `include: true` are,
 * and never a type whose role is `skip`.
 */
export function analyzeModel(contentTypes: ContentType[], config: ContentfulConfig): ModelAnalysis {
  const types = new Map<string, TypeAnalysis>();
  for (const type of contentTypes) types.set(type.sys.id, analyzeType(type, config));
  const listed = Object.entries(config.contentTypes);
  const included =
    listed.length === 0
      ? [...types.values()].filter((type) => type.role === "page").map((type) => type.id)
      : listed
          .filter(
            ([id, setting]) => setting.include && types.has(id) && types.get(id)?.role !== "skip"
          )
          .map(([id]) => id);
  const unknown = listed.map(([id]) => id).filter((id) => !types.has(id));
  return { types, included: included.sort(), unknown };
}
