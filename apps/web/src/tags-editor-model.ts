import { tagIssues, type PageType, type TagIssues } from "@flagstage/plugins/tags-rules";

export type ConditionDraft = {
  paths: string;
  hosts: string;
  pageTypes: PageType[];
  collections: string;
};

/** One custom tag as the editor holds it while a person types. Text fields stay as typed. */
export type TagDraft = {
  key: string;
  /** Fields the form does not edit, such as `attrs` from an import, kept as they were. */
  extra: Record<string, unknown>;
  id: string;
  idEdited: boolean;
  name: string;
  enabled: boolean;
  kind: "src" | "inline";
  src: string;
  inline: string;
  consent: string;
  when: string;
  placement: string;
  order: string;
  edited: boolean;
  include: ConditionDraft;
  exclude: ConditionDraft;
};

const EDITED_FIELDS = [
  "id",
  "name",
  "enabled",
  "src",
  "inline",
  "consent",
  "when",
  "placement",
  "order",
  "conditions"
];

const text = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const conditionDraft = (value: unknown): ConditionDraft => {
  const group = (value ?? {}) as Record<string, unknown>;
  return {
    paths: list(group.paths).join("\n"),
    hosts: list(group.hosts).join("\n"),
    pageTypes: list(group.pageTypes) as PageType[],
    collections: list(group.collections).join("\n")
  };
};

export const EMPTY_TAG: Omit<TagDraft, "key"> = {
  extra: {},
  id: "",
  idEdited: false,
  name: "",
  enabled: true,
  kind: "src",
  src: "",
  inline: "",
  consent: "marketing",
  when: "load",
  placement: "head",
  order: "0",
  edited: false,
  include: { paths: "", hosts: "", pageTypes: [], collections: "" },
  exclude: { paths: "", hosts: "", pageTypes: [], collections: "" }
};

export function draftFrom(tag: unknown, key: string): TagDraft {
  const value = (tag ?? {}) as Record<string, unknown>;
  const conditions = (value.conditions ?? {}) as Record<string, unknown>;
  return {
    ...EMPTY_TAG,
    key,
    extra: Object.fromEntries(
      Object.entries(value).filter(([name]) => !EDITED_FIELDS.includes(name))
    ),
    id: text(value.id),
    idEdited: true,
    name: text(value.name),
    enabled: value.enabled !== false,
    kind: typeof value.inline === "string" ? "inline" : "src",
    src: text(value.src),
    inline: text(value.inline),
    consent: text(value.consent) || "marketing",
    when: text(value.when) || "load",
    placement: text(value.placement) || "head",
    order: String(typeof value.order === "number" ? value.order : 0),
    include: conditionDraft(conditions.include),
    exclude: conditionDraft(conditions.exclude)
  };
}

const lines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

const conditionSettings = (draft: ConditionDraft) => ({
  paths: lines(draft.paths),
  hosts: lines(draft.hosts),
  pageTypes: draft.pageTypes,
  collections: lines(draft.collections)
});

const orderOf = (draft: TagDraft) => (draft.order.trim() === "" ? 0 : Number(draft.order));

/** The tags as the plugin's `customTags` setting. */
export function settingsFrom(drafts: readonly TagDraft[]): unknown[] {
  return drafts.map((draft) => ({
    ...draft.extra,
    id: draft.id.trim(),
    name: draft.name.trim(),
    enabled: draft.enabled,
    ...(draft.kind === "src" ? { src: draft.src.trim() } : { inline: draft.inline }),
    consent: draft.consent,
    when: draft.when,
    placement: draft.placement,
    order: orderOf(draft),
    conditions: {
      include: conditionSettings(draft.include),
      exclude: conditionSettings(draft.exclude)
    }
  }));
}

export type DraftIssues = TagIssues;

/** What is wrong with each tag's fields, by position. A tag with nothing wrong has an empty record. */
export function draftIssues(drafts: readonly TagDraft[]): DraftIssues[] {
  const seen = new Set<string>();
  return drafts.map((draft) => {
    const include = conditionSettings(draft.include);
    const exclude = conditionSettings(draft.exclude);
    const issues = tagIssues({
      id: draft.id.trim(),
      ...(draft.kind === "src" ? { src: draft.src.trim() } : { inline: draft.inline }),
      order: orderOf(draft),
      include,
      exclude
    });
    const id = draft.id.trim();
    if (!issues.id && seen.has(id)) issues.id = "Another tag already uses this ID.";
    seen.add(id);
    return issues;
  });
}

/** A tag ID from a name: `Live Chat!` is `live-chat`. */
export function idFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return /^[a-z]/.test(slug) ? slug : slug ? `t-${slug}`.slice(0, 32) : "";
}
