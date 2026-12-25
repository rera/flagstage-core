import type { Records } from "./records";
import { MAX_NESTING } from "./embeds";
import { MAX_DEPTH, type FieldTypes } from "./data";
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

  /** Keep only the active record and, for synchronous rendering, its linked inputs. */
  async prepare(id: string, render = false, linkCard?: (type: string) => boolean) {
    const records = this.records;
    if (!records) return this.entry(id);
    this.entries.clear();
    this.assets.clear();
    this.entryCache.clear();
    this.assetCache.clear();
    let remaining = 24 * 1024 * 1024;
    const charge = (size: number) => {
      remaining -= size;
      if (remaining < 0)
        throw new Error("Contentful page exceeds the linked content budget: " + id);
    };
    // An embedded template can start a fresh data traversal at each
    // nesting level. Never follow chains of links beyond rendering depth.
    const maxDepth = (MAX_DEPTH + 1) * (MAX_NESTING + 1);
    const queue = new Map([[id, { depth: 0, pageLinks: 0 }]]);
    for (const [key, { depth, pageLinks }] of queue) {
      const ref = records.entries.get(key);
      if (!ref) continue;
      charge(ref.size);
      this.addEntry(await records.read<Entry>(ref));
      if (!render) break;
      if (depth >= maxDepth) continue;
      // Embedded pages without a template render as link cards. Beyond
      // the data traversal they need no links of their own.
      const consecutive = depth && linkCard?.(ref.type) ? pageLinks + 1 : 0;
      if (consecutive > MAX_DEPTH) continue;
      for (const { sys } of this.linksOfResolved(this.entry(key)!)) {
        if (sys.linkType === "Entry") {
          if (!queue.has(sys.id)) queue.set(sys.id, { depth: depth + 1, pageLinks: consecutive });
        } else if (!this.assets.has(sys.id)) {
          const asset = records.assets.get(sys.id);
          if (!asset) continue;
          charge(asset.size);
          this.addAsset(await records.read<Asset>(asset));
        }
      }
    }
    return this.entry(id);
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
