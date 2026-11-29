import type { PageFacts, SiteIndex } from "../types";

/**
 * A page reference as it is compared: a site path without the host, query,
 * fragment, `index.html`, `.html`, or trailing slash. An id has none of
 * those and stays as it is.
 */
export function refKey(value: string): string {
  let ref = value.trim();
  ref = ref.replace(/^(https?:)?\/\/[^/]+/i, "");
  ref = (ref.split(/[?#]/)[0] ?? "").replace(/\/index\.html?$/i, "/").replace(/\.html?$/i, "");
  if (ref.length > 1) ref = ref.replace(/\/+$/, "");
  return ref === "" ? "/" : ref;
}

const lookups = new WeakMap<SiteIndex, Map<string, PageFacts>>();

/** The record a reference names, by id, URL, or file path. Null when the index has no such page. */
export function resolveRef(index: SiteIndex, ref: string): PageFacts | null {
  let map = lookups.get(index);
  if (!map) {
    map = new Map();
    for (const page of index.pages) {
      for (const key of [refKey(page.url), refKey(`/${page.path}`), page.id]) {
        if (!map.has(key)) map.set(key, page);
      }
    }
    lookups.set(index, map);
  }
  return map.get(refKey(ref)) ?? map.get(ref.trim()) ?? null;
}

/** Split a comma-separated attribute or a stored list into references. */
export function refList(value: string | readonly string[] | undefined): string[] {
  const items = typeof value === "string" ? value.split(",") : (value ?? []);
  return items.map((item) => item.trim()).filter((item) => item !== "");
}
