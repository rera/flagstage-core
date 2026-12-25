import type { CdaClient } from "./client";
import { limitFor, type ContentfulConfig } from "./config";
import type { FieldTypes } from "./data";
import { ContentGraph } from "./graph";
import type { ModelAnalysis } from "./model";
import { decodeStore, type SavedState } from "./state";
import type { Records } from "./records";
import type { Link, Locale } from "./types";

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
  records: Records;
  client: CdaClient;
  config: ContentfulConfig;
  model: ModelAnalysis;
  locales: Locale[];
  fieldTypes?: FieldTypes;
  previous: SavedState | null;
  previousStore: AsyncIterable<Uint8Array> | null;
  onStep?: (found: number, done: number) => Promise<void> | void;
};

const ENTRY_STREAM = (type: string) => `Entry:${type}`;
const ASSET_STREAM = "Asset";
const DELETION_STREAM = "Deletion";

function orderFor(config: ContentfulConfig): string {
  return config.sampleOrder === "newest" ? "-sys.createdAt,sys.id" : "sys.createdAt,sys.id";
}

export function canSync(config: ContentfulConfig): boolean {
  return config.mode !== "query" && !config.preview;
}

export async function loadContent(input: LoadInput): Promise<LoadResult> {
  const { client, config, model, records } = input;
  const graph = new ContentGraph(input.locales, config.locale, input.fieldTypes, records);
  const selected = new Map<string, string[]>();
  const perType = new Map<string, TypeLoad>();
  const syncTokens: Record<string, string> = {};
  const synced = { entries: new Set<string>(), assets: new Set<string>() };
  const previousTokens = input.previous?.syncTokens ?? {};
  const resume =
    input.previousStore && input.previous && (await decodeStore(input.previousStore, records));

  const syncTypes = model.included.filter((id) => canSync(config) && limitFor(config, id) === null);
  const queryTypes = model.included.filter((id) => !syncTypes.includes(id));

  let found = 0;
  const step = async () => {
    await input.onStep?.(found, 0);
  };

  for (const type of syncTypes) {
    const key = ENTRY_STREAM(type);
    const token = resume ? previousTokens[key] : undefined;
    if (!token) {
      for (const [id, entry] of records.entries) {
        if (entry.type === type) records.entries.delete(id);
      }
    }
    const result = await client.sync(
      token ? { token } : { params: { type: "Entry", contentType: type } },
      async (page) => {
        for (const entry of page.entries) await records.addEntry(entry);
        found += page.entries.length;
      }
    );
    syncTokens[key] = result.nextSyncToken;
    perType.set(type, {
      id: type,
      selected: 0,
      limit: null,
      via: "sync",
      delta: Boolean(token)
    });

    await step();
  }

  if (syncTypes.length > 0) {
    const assetToken = resume ? previousTokens[ASSET_STREAM] : undefined;
    if (!assetToken) records.assets.clear();
    const assets = await client.sync(
      assetToken ? { token: assetToken } : { params: { type: "Asset" } },
      async (page) => {
        for (const asset of page.assets) await records.addAsset(asset);
        for (const id of page.deletedAssets) records.assets.delete(id);
      }
    );
    syncTokens[ASSET_STREAM] = assets.nextSyncToken;

    const deletionToken = resume ? previousTokens[DELETION_STREAM] : undefined;
    const deletions = await client.sync(
      deletionToken ? { token: deletionToken } : { params: { type: "Deletion" } },
      async (page) => {
        if (!deletionToken) return;
        for (const id of page.deletedEntries) records.entries.delete(id);
        for (const id of page.deletedAssets) records.assets.delete(id);
      }
    );
    syncTokens[DELETION_STREAM] = deletions.nextSyncToken;
  }

  for (const type of syncTypes) {
    const ids = [...records.entries.keys()]
      .filter((id) => records.entries.get(id)?.type === type)
      .sort((left, right) => {
        const a = records.entries.get(left)!.createdAt;
        const b = records.entries.get(right)!.createdAt;
        if (a !== b) return config.sampleOrder === "newest" ? (a < b ? 1 : -1) : a < b ? -1 : 1;
        return left < right ? -1 : 1;
      });
    selected.set(type, ids);
    const load = perType.get(type);
    if (load) load.selected = ids.length;
    for (const id of ids) synced.entries.add(id);
  }
  for (const id of records.assets.keys()) synced.assets.add(id);

  for (const type of queryTypes) {
    const limit = limitFor(config, type);
    const ids: string[] = [];
    await client.entries(
      {
        contentType: type,
        max: limit,
        order: orderFor(config),
        include: config.linkDepth,
        pagination: config.pagination
      },
      async (result) => {
        for (const entry of result.linked)
          if (!records.entries.has(entry.sys.id)) await records.addEntry(entry);
        for (const entry of result.entries) {
          await records.addEntry(entry);
          ids.push(entry.sys.id);
        }
        for (const asset of result.assets)
          if (!records.assets.has(asset.sys.id)) await records.addAsset(asset);
      }
    );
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

  const unresolved = await resolveLinks(client, graph, records, selected, config.linkDepth);
  return { graph, selected, syncTokens, perType, unresolved, synced };
}

/**
 * Fetches entries and assets that selected entries link to and the first read
 * did not hold. A link whose target is not published stays unresolved.
 */
async function resolveLinks(
  client: CdaClient,
  graph: ContentGraph,
  records: Records,
  selected: Map<string, string[]>,
  depth: number
): Promise<Unresolved[]> {
  const unresolved = new Map<string, Unresolved>();
  const tried = new Set<string>();
  let frontier = [...selected.values()].flat();
  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const needEntries = new Map<string, Unresolved>();
    const needAssets = new Map<string, Unresolved>();
    const next = new Set<string>();
    for (const id of frontier) {
      const entry = await graph.prepare(id);
      if (!entry) continue;
      for (const link of graph.linksOfResolved(entry)) {
        const key = `${link.sys.linkType}:${link.sys.id}`;
        const held =
          link.sys.linkType === "Asset"
            ? records.assets.has(link.sys.id)
            : records.entries.has(link.sys.id);
        if (held) {
          if (link.sys.linkType === "Entry") next.add(link.sys.id);
          continue;
        }
        if (tried.has(key)) continue;
        tried.add(key);
        const need = { from: id, link };
        if (link.sys.linkType === "Asset") needAssets.set(link.sys.id, need);
        else needEntries.set(link.sys.id, need);
      }
    }
    const entryIds = [...needEntries.keys()];
    for (let start = 0; start < entryIds.length; start += 30) {
      const fetched = await client.entriesByIds(entryIds.slice(start, start + 30), 1);
      for (const entry of fetched.linked)
        if (!records.entries.has(entry.sys.id)) await records.addEntry(entry);
      for (const entry of fetched.entries) {
        await records.addEntry(entry);
        next.add(entry.sys.id);
      }
      for (const asset of fetched.assets)
        if (!records.assets.has(asset.sys.id)) await records.addAsset(asset);
    }
    for (const [id, need] of needEntries) {
      if (!records.entries.has(id)) unresolved.set(`Entry:${id}`, need);
    }
    const assetIds = [...needAssets.keys()];
    for (let start = 0; start < assetIds.length; start += 30) {
      const fetched = await client.assetsByIds(assetIds.slice(start, start + 30));
      for (const asset of fetched) await records.addAsset(asset);
    }
    for (const [id, need] of needAssets) {
      if (!records.assets.has(id)) unresolved.set(`Asset:${id}`, need);
    }
    frontier = [...next];
  }
  return [...unresolved.values()];
}
