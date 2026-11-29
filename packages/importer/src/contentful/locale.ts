import type { Asset, AssetFile, Entry, Link, Locale } from "./types";

/**
 * Locales and field resolution.
 *
 * Entries and assets are held with every locale. A field value is chosen by
 * walking the requested locale, then its fallback chain from the Locales API,
 * then the space default. That is what the Content Delivery API does when you
 * ask for one locale, so a re-import reads the same content.
 */

export function localeChain(locales: readonly Locale[], wanted: string | undefined): string[] {
  const byCode = new Map(locales.map((locale) => [locale.code, locale]));
  const fallback = locales.find((locale) => locale.default)?.code;
  const chain: string[] = [];
  let code: string | null | undefined = wanted && byCode.has(wanted) ? wanted : fallback;
  while (code && !chain.includes(code)) {
    chain.push(code);
    code = byCode.get(code)?.fallbackCode;
  }
  if (fallback && !chain.includes(fallback)) chain.push(fallback);
  return chain;
}

export function pickLocale<T>(
  field: Record<string, T> | undefined,
  chain: readonly string[]
): T | undefined {
  if (!field || typeof field !== "object") return undefined;
  for (const code of chain) {
    const value = field[code];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

/** An entry with one value per field. Links are still `Link` objects. */
export type Resolved = {
  id: string;
  type: string;
  createdAt: string | undefined;
  updatedAt: string | undefined;
  fields: Record<string, unknown>;
};

export function resolveEntry(entry: Entry, chain: readonly string[]): Resolved {
  const fields: Record<string, unknown> = {};
  for (const [id, byLocale] of Object.entries(entry.fields ?? {})) {
    const value = pickLocale(byLocale, chain);
    if (value !== undefined) fields[id] = value;
  }
  return {
    id: entry.sys.id,
    type: entry.sys.contentType?.sys.id ?? "",
    createdAt: entry.sys.createdAt,
    updatedAt: entry.sys.updatedAt,
    fields
  };
}

export type ResolvedAsset = {
  id: string;
  title: string;
  description: string;
  file: AssetFile | undefined;
  updatedAt: string | undefined;
};

export function resolveAsset(asset: Asset, chain: readonly string[]): ResolvedAsset {
  return {
    id: asset.sys.id,
    title: pickLocale(asset.fields?.title, chain) ?? "",
    description: pickLocale(asset.fields?.description, chain) ?? "",
    file: pickLocale(asset.fields?.file, chain),
    updatedAt: asset.sys.updatedAt
  };
}

export function isLink(value: unknown): value is Link {
  if (!value || typeof value !== "object") return false;
  const sys = (value as { sys?: { type?: unknown; id?: unknown } }).sys;
  return sys?.type === "Link" && typeof sys.id === "string";
}

/** Every Link inside a resolved field value, including links in rich text node data. */
export function linksIn(value: unknown, into: Link[] = []): Link[] {
  if (isLink(value)) {
    into.push(value);
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) linksIn(item, into);
    return into;
  }
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) linksIn(child, into);
  }
  return into;
}
