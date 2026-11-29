import type { CdaClient } from "./client";
import { limitFor, type ContentfulConfig } from "./config";
import type { FieldTypes } from "./data";
import { ContentGraph } from "./graph";
import type { ModelAnalysis } from "./model";
import type { SavedState, SavedStore } from "./state";
import type { Asset, Entry, Link, Locale } from "./types";

/**
 * Reads the entries a run needs into a `ContentGraph`.
 *
 * Types with no limit are read through the Sync API when allowed, so a second
 * run only transfers what changed. Types with a sample limit are read through
 * the Entries endpoint, newest (or oldest) first, up to the limit. Links the
 * first read did not include are fetched by ID, up to `linkDepth` levels.
 */

export type TypeLoad = {
  id: string;
  /** How many entries this run kept for the type. */
  selected: number;
  /** The limit that applied, or null for none. */
  limit: number | null;
  via: "sync" | "query";
  /** True when this run was a delta against a saved sync token. */
  delta: boolean;
};

export type Unresolved = { from: string; link: Link };

export type LoadResult = {
  graph: ContentGraph;
  /** Content type ID to the IDs of the entries imported for it. */
  selected: Map<string, string[]>;
  syncTokens: Record<string, string>;
  perType: Map<string, TypeLoad>;
  unresolved: Unresolved[];
  /** Entries and assets that came from sync streams, for the saved store. */
  synced: { entries: Set<string>; assets: Set<string> };
};

export type LoadInput = {
  client: CdaClient;
  config: ContentfulConfig;
  model: ModelAnalysis;
  locales: Locale[];
  fieldTypes?: FieldTypes;
  previous: SavedState | null;
  previousStore: SavedStore | null;
  onStep?: (found: number, done: number) => Promise<void> | void;
};

const ENTRY_STREAM = (type: string) => `Entry:${type}`;
const ASSET_STREAM = "Asset";
const DELETION_STREAM = "Deletion";

function orderFor(config: ContentfulConfig): string {
  return config.sampleOrder === "newest" ? "-sys.createdAt,sys.id" : "sys.createdAt,sys.id";
}

function typeOf(entry: Entry): string {
  return entry.sys.contentType?.sys.id ?? "";
}

export function canSync(config: ContentfulConfig): boolean {
  return config.mode !== "query" && !config.preview;
}

export async function loadContent(input: LoadInput): Promise<LoadResult> {
  const { client, config, model } = input;
  const graph = new ContentGraph(input.locales, config.locale, input.fieldTypes);
  const selected = new Map<string, string[]>();
  const perType = new Map<string, TypeLoad>();
  const syncTokens: Record<string, string> = {};
  const synced = { entries: new Set<string>(), assets: new Set<string>() };
  const previousTokens = input.previous?.syncTokens ?? {};
  const resume = input.previousStore !== null && input.previous !== null;

  if (resume) {
    for (const entry of input.previousStore?.entries ?? []) graph.addEntry(entry);
    for (const asset of input.previousStore?.assets ?? []) graph.addAsset(asset);
  }

  const syncTypes = model.included.filter((id) => canSync(config) && limitFor(config, id) === null);
  const queryTypes = model.included.filter((id) => !syncTypes.includes(id));

  let found = 0;
  const step = async () => {
    await input.onStep?.(found, 0);
  };

  for (const type of syncTypes) {
    const key = ENTRY_STREAM(type);
    const token = resume ? previousTokens[key] : undefined;
    const result = token
      ? await client.sync({ token })
      : await client.sync({ params: { type: "Entry", contentType: type } });
    if (!token) {
      for (const entry of [...graph.entries.values()]) {
        if (typeOf(entry) === type) graph.removeEntry(entry.sys.id);
      }
    }
    for (const entry of result.entries) {
      graph.addEntry(entry);
    }
    syncTokens[key] = result.nextSyncToken;
    perType.set(type, {
      id: type,
      selected: 0,
      limit: null,
      via: "sync",
      delta: Boolean(token)
    });
    found += result.entries.length;
    await step();
  }

  if (syncTypes.length > 0) {
    const assetToken = resume ? previousTokens[ASSET_STREAM] : undefined;
    const assets = assetToken
      ? await client.sync({ token: assetToken })
      : await client.sync({ params: { type: "Asset" } });
    if (!assetToken) {
      for (const id of [...graph.assets.keys()]) graph.removeAsset(id);
    }
    for (const asset of assets.assets) graph.addAsset(asset);
    for (const id of assets.deletedAssets) graph.removeAsset(id);
    syncTokens[ASSET_STREAM] = assets.nextSyncToken;

    const deletionToken = resume ? previousTokens[DELETION_STREAM] : undefined;
    const deletions = deletionToken
      ? await client.sync({ token: deletionToken })
      : await client.sync({ params: { type: "Deletion" } });
    if (deletionToken) {
      for (const id of deletions.deletedEntries) graph.removeEntry(id);
      for (const id of deletions.deletedAssets) graph.removeAsset(id);
    }
    syncTokens[DELETION_STREAM] = deletions.nextSyncToken;
  }

  for (const type of syncTypes) {
    const ids = [...graph.entries.values()]
      .filter((entry) => typeOf(entry) === type)
      .sort((left, right) => compareEntries(left, right, config))
      .map((entry) => entry.sys.id);
    selected.set(type, ids);
    const load = perType.get(type);
    if (load) load.selected = ids.length;
    for (const id of ids) synced.entries.add(id);
  }
  for (const id of graph.assets.keys()) synced.assets.add(id);

  for (const type of queryTypes) {
    const limit = limitFor(config, type);
    const result = await client.entries({
      contentType: type,
      max: limit,
      order: orderFor(config),
      include: config.linkDepth,
      pagination: config.pagination
    });
    for (const entry of result.linked) if (!graph.entries.has(entry.sys.id)) graph.addEntry(entry);
    for (const entry of result.entries) graph.addEntry(entry);
    for (const asset of result.assets) if (!graph.assets.has(asset.sys.id)) graph.addAsset(asset);
    const ids = result.entries.map((entry) => entry.sys.id);
    selected.set(type, ids);
    perType.set(type, {
      id: type,
      selected: ids.length,
      limit,
      via: "query",
      delta: false
    });
    found += ids.length;
    await step();
  }

  const unresolved = await resolveLinks(client, graph, selected, config.linkDepth);
  return { graph, selected, syncTokens, perType, unresolved, synced };
}

function compareEntries(left: Entry, right: Entry, config: ContentfulConfig): number {
  const a = left.sys.createdAt ?? "";
  const b = right.sys.createdAt ?? "";
  if (a !== b) return config.sampleOrder === "newest" ? (a < b ? 1 : -1) : a < b ? -1 : 1;
  return left.sys.id < right.sys.id ? -1 : 1;
}

/**
 * Fetches entries and assets that selected entries link to and the first read
 * did not hold. A link whose target is not published stays unresolved.
 */
async function resolveLinks(
  client: CdaClient,
  graph: ContentGraph,
  selected: Map<string, string[]>,
  depth: number
): Promise<Unresolved[]> {
  const unresolved = new Map<string, Unresolved>();
  const tried = new Set<string>();
  let frontier = [...selected.values()].flat();
  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const needEntries = new Map<string, Unresolved>();
    const needAssets = new Map<string, Unresolved>();
    const next: string[] = [];
    for (const id of frontier) {
      const entry = graph.entry(id);
      if (!entry) continue;
      for (const link of graph.linksOfResolved(entry)) {
        const key = `${link.sys.linkType}:${link.sys.id}`;
        const held =
          link.sys.linkType === "Asset"
            ? graph.assets.has(link.sys.id)
            : graph.entries.has(link.sys.id);
        if (held) {
          if (link.sys.linkType === "Entry") next.push(link.sys.id);
          continue;
        }
        if (tried.has(key)) continue;
        tried.add(key);
        const need = { from: id, link };
        if (link.sys.linkType === "Asset") needAssets.set(link.sys.id, need);
        else needEntries.set(link.sys.id, need);
      }
    }
    if (needEntries.size > 0) {
      const fetched = await client.entriesByIds([...needEntries.keys()], 1);
      for (const entry of fetched.linked)
        if (!graph.entries.has(entry.sys.id)) graph.addEntry(entry);
      for (const entry of fetched.entries) {
        graph.addEntry(entry);
        next.push(entry.sys.id);
      }
      for (const asset of fetched.assets)
        if (!graph.assets.has(asset.sys.id)) graph.addAsset(asset);
      for (const [id, need] of needEntries) {
        if (!graph.entries.has(id)) unresolved.set(`Entry:${id}`, need);
      }
    }
    if (needAssets.size > 0) {
      const fetched: Asset[] = await client.assetsByIds([...needAssets.keys()]);
      for (const asset of fetched) graph.addAsset(asset);
      for (const [id, need] of needAssets) {
        if (!graph.assets.has(id)) unresolved.set(`Asset:${id}`, need);
      }
    }
    frontier = [...new Set(next)];
  }
  return [...unresolved.values()];
}
