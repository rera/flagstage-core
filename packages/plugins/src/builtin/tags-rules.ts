/**
 * What makes a custom tag's fields valid. This file has no imports, so the
 * editor's browser code can use it as well as the settings schema, and the two
 * cannot drift apart.
 */

export const TAG_ID = /^[a-z][a-z0-9-]{0,31}$/;
export const TAG_ID_MESSAGE = "Use lowercase letters, digits, and dashes, starting with a letter.";
export const MAX_INLINE = 20_000;
export const PATH_PATTERN = /^\/\S*$/;
export const PATH_MESSAGE = "Start with / and use no spaces. * stands for any run of characters.";
export const HOST_PATTERN = /^[a-z0-9*][a-z0-9.*-]*$/i;
export const HOST_MESSAGE =
  "Give a host name such as www.example.com, with no https:// or path. * stands for any run of characters.";

export const PAGE_TYPES = ["home", "article", "page"] as const;
export type PageType = (typeof PAGE_TYPES)[number];
export const PLACEMENTS = ["head", "body-open", "body-end"] as const;
export type Placement = (typeof PLACEMENTS)[number];
export const TAG_CONSENT = ["functional", "analytics", "marketing"] as const;
export const TAG_TIMING = ["load", "idle"] as const;

export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export type TagFields = {
  id: string;
  src?: string;
  inline?: string;
  order: number;
  include: { paths: string[]; hosts: string[] };
  exclude: { paths: string[]; hosts: string[] };
};

export type TagIssues = Partial<
  Record<
    | "id"
    | "src"
    | "inline"
    | "order"
    | "includePaths"
    | "includeHosts"
    | "excludePaths"
    | "excludeHosts",
    string
  >
>;

/** A message for each field of a custom tag that is not valid, keyed by the field. */
export function tagIssues(tag: TagFields): TagIssues {
  const issues: TagIssues = {};
  if (!TAG_ID.test(tag.id)) issues.id = TAG_ID_MESSAGE;
  if (tag.src !== undefined && !isHttpsUrl(tag.src)) {
    issues.src = "Give the full script address, starting with https://.";
  } else if (tag.src === "") {
    issues.src = "Give the script address.";
  }
  if (tag.inline !== undefined) {
    if (tag.inline.trim() === "") issues.inline = "Give the code to run.";
    else if (tag.inline.length > MAX_INLINE) {
      issues.inline = `Keep the code under ${MAX_INLINE.toLocaleString("en-US")} characters.`;
    }
  }
  if (!Number.isInteger(tag.order)) issues.order = "Use a whole number.";
  if (!tag.include.paths.every((path) => PATH_PATTERN.test(path)))
    issues.includePaths = PATH_MESSAGE;
  if (!tag.exclude.paths.every((path) => PATH_PATTERN.test(path)))
    issues.excludePaths = PATH_MESSAGE;
  if (!tag.include.hosts.every((host) => HOST_PATTERN.test(host)))
    issues.includeHosts = HOST_MESSAGE;
  if (!tag.exclude.hosts.every((host) => HOST_PATTERN.test(host)))
    issues.excludeHosts = HOST_MESSAGE;
  return issues;
}
