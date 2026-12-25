import type { Records } from "./records";
import type { FieldTypes } from "./data";
import {
  defaultLocale,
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
  /** The chain, then the default. For fields whose localization is not known, and for assets. */
  private readonly lenient: string[];
  private readonly defaults: string[];
  private readonly entryCache = new Map<string, Resolved>();
  private readonly assetCache = new Map<string, ResolvedAsset>();

  constructor(
    readonly locales: readonly Locale[],
    locale: string | undefined,
    private readonly fieldTypes: FieldTypes = new Map(),
    readonly records?: Records
  ) {
    this.chain = localeChain(locales, locale);
    const fallback = defaultLocale(locales);
    this.defaults = fallback ? [fallback] : [];
    this.lenient =
      fallback && !this.chain.includes(fallback) ? [...this.chain, fallback] : this.chain;
  }

  private pending?: { entries: Set<string>; assets: Set<string> };

  get waitingForLinks() {
    return !!(this.pending?.entries.size || this.pending?.assets.size);
  }

  // Renderers are synchronous. Discover missing lookups one layer at a time,
  // loading each staged record once before the final render.
  async prepare(
    id: string,
    probe?: (entry: Resolved) => void,
    mode: "render" | "sample" = "render"
  ) {
    const records = this.records;
    if (!records) return this.entry(id);
    this.entries.clear();
    this.assets.clear();
    this.entryCache.clear();
    this.assetCache.clear();
    let remaining = 24 * 1024 * 1024;
    const root = records.entries.get(id);
    if (!root) return undefined;
    remaining -= root.size;
    if (remaining < 0) throw new Error("Contentful entry exceeds the page budget: " + id);
    this.addEntry(await records.read<Entry>(root));
    const entry = this.entry(id)!;
    if (!probe) return entry;
    for (;;) {
      const entries = new Set<string>();
      const assets = new Set<string>();
      this.pending = { entries, assets };
      try {
        probe(entry);
      } finally {
        this.pending = undefined;
      }
      if (!entries.size && !assets.size) return entry;
      for (const key of entries) remaining -= records.entries.get(key)!.size;
      for (const key of assets) remaining -= records.assets.get(key)!.size;
      if (remaining < 0) {
        // Sampling searches all fields for candidates. An oversized sample is
        // optional, but a real render must never silently omit required links.
        if (mode === "sample") return undefined;
        throw new Error("Contentful page exceeds the linked content budget: " + id);
      }
      for (const key of entries)
        this.addEntry(await records.read<Entry>(records.entries.get(key)!));
      for (const key of assets) this.addAsset(await records.read<Asset>(records.assets.get(key)!));
    }
  }

  private chainFor(type: string, fieldId: string): readonly string[] {
    const localized = this.fieldTypes.get(type)?.get(fieldId)?.localized;
    if (localized === true) return this.chain;
    if (localized === false) return this.defaults;
    return this.lenient;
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
    if (!raw && this.pending && this.records?.entries.has(id)) this.pending.entries.add(id);
    if (!raw) return undefined;
    const type = raw.sys.contentType?.sys.id ?? "";
    const resolved = resolveEntry(raw, (fieldId) => this.chainFor(type, fieldId));
    this.entryCache.set(id, resolved);
    return resolved;
  }

  asset(id: string): ResolvedAsset | undefined {
    const cached = this.assetCache.get(id);
    if (cached) return cached;
    const raw = this.assets.get(id);
    if (!raw && this.pending && this.records?.assets.has(id)) this.pending.assets.add(id);
    if (!raw) return undefined;
    const resolved = resolveAsset(raw, this.lenient);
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
