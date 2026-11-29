import {
  isLink,
  linksIn,
  localeChain,
  resolveAsset,
  resolveEntry,
  type Resolved,
  type ResolvedAsset
} from "./locale";
import type { Asset, Entry, Link, Locale } from "./types";

/**
 * The entries and assets held for one import, with locale resolution and link
 * lookup on top. Entries are kept as the API sent them (every locale) and
 * resolved on read, so a different locale does not need another fetch.
 */
export class ContentGraph {
  readonly entries = new Map<string, Entry>();
  readonly assets = new Map<string, Asset>();
  readonly chain: string[];
  private readonly entryCache = new Map<string, Resolved>();
  private readonly assetCache = new Map<string, ResolvedAsset>();

  constructor(
    readonly locales: readonly Locale[],
    locale: string | undefined
  ) {
    this.chain = localeChain(locales, locale);
  }

  addEntry(entry: Entry): void {
    this.entries.set(entry.sys.id, entry);
    this.entryCache.delete(entry.sys.id);
  }

  addAsset(asset: Asset): void {
    this.assets.set(asset.sys.id, asset);
    this.assetCache.delete(asset.sys.id);
  }

  removeEntry(id: string): void {
    this.entries.delete(id);
    this.entryCache.delete(id);
  }

  removeAsset(id: string): void {
    this.assets.delete(id);
    this.assetCache.delete(id);
  }

  entry(id: string): Resolved | undefined {
    const cached = this.entryCache.get(id);
    if (cached) return cached;
    const raw = this.entries.get(id);
    if (!raw) return undefined;
    const resolved = resolveEntry(raw, this.chain);
    this.entryCache.set(id, resolved);
    return resolved;
  }

  asset(id: string): ResolvedAsset | undefined {
    const cached = this.assetCache.get(id);
    if (cached) return cached;
    const raw = this.assets.get(id);
    if (!raw) return undefined;
    const resolved = resolveAsset(raw, this.chain);
    this.assetCache.set(id, resolved);
    return resolved;
  }

  /** The entry or asset a link points to, or undefined when it is not held (unpublished, deleted, or not fetched). */
  target(link: Link): Resolved | ResolvedAsset | undefined {
    return link.sys.linkType === "Asset" ? this.asset(link.sys.id) : this.entry(link.sys.id);
  }

  /** Links in every field of an entry, in every locale. Used to find what else to fetch. */
  linksOf(entry: Entry): Link[] {
    const found: Link[] = [];
    for (const byLocale of Object.values(entry.fields ?? {})) {
      for (const value of Object.values(byLocale ?? {})) linksIn(value, found);
    }
    return found.filter((link) => link.sys.linkType === "Entry" || link.sys.linkType === "Asset");
  }

  /** Links in the fields of an entry for the active locale only. */
  linksOfResolved(entry: Resolved): Link[] {
    return linksIn(entry.fields).filter(
      (link) => link.sys.linkType === "Entry" || link.sys.linkType === "Asset"
    );
  }
}

export { isLink };
