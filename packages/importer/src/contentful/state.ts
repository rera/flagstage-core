import { createGzip, createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { JSONParser } from "@streamparser/json";
import type { Records } from "./records";
import type { ContentGraph } from "./graph";

import type { Asset, Entry } from "./types";

/**
 * What a Contentful import leaves in the snapshot so the next one can be a
 * delta. Both files sit under `.flagstage/`, which preview and the live host
 * do not serve.
 *
 * `state.json` is small: sync tokens, the path of every page, and which
 * templates were derived. `sync-store.json.gz` holds the entries and assets
 * the Sync API sent, because a delta only carries what changed.
 */

export const STATE_PATH = ".flagstage/contentful/state.json";
export const STORE_PATH = ".flagstage/contentful/sync-store.json.gz";

export type SavedTemplate = {
  /** Public pages the template was derived from. Empty for a generated fallback. */
  urls: string[];
  origin: "derived" | "fallback";
  bindings: number;
  /** Parts of the sampled pages left to a plugin. Kept so a re-import that reuses the template still reports them. */
  areas?: Array<{ kind: "video" | "embed" | "related"; evidence: string; where: string }>;
};

export type SavedState = {
  version: 1;
  spaceId: string;
  environment: string;
  savedAt: string;
  /** Sync stream key to the `sync_token` from its last page. */
  syncTokens: Record<string, string>;
  /** Entry ID to the path its page was written at. */
  pages: Record<string, string>;
  templates: Record<string, SavedTemplate>;
  /**
   * Stylesheets, scripts, fonts, and images that came from the sampled public
   * pages. A re-import that reuses a template does not sample again, so it
   * carries these forward from the previous snapshot.
   */
  siteFiles: Array<{ path: string; contentType: string }>;
};

const TEXT = new TextDecoder();

export function encodeState(state: SavedState): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(state, null, 2));
}

export function decodeState(
  bytes: Uint8Array | null,
  spaceId: string,
  environment: string
): SavedState | null {
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(TEXT.decode(bytes)) as Partial<SavedState>;
    if (parsed.version !== 1) return null;
    if (parsed.spaceId !== spaceId || parsed.environment !== environment) return null;
    return {
      version: 1,
      spaceId,
      environment,
      savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : "",
      syncTokens: stringMap(parsed.syncTokens),
      pages: stringMap(parsed.pages),
      templates: parsed.templates && typeof parsed.templates === "object" ? parsed.templates : {},
      siteFiles: Array.isArray(parsed.siteFiles)
        ? parsed.siteFiles.filter(
            (item): item is { path: string; contentType: string } =>
              !!item && typeof item.path === "string" && typeof item.contentType === "string"
          )
        : []
    };
  } catch {
    return null;
  }
}

function stringMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

// Preserve the original gzip JSON format while encoding only one record at a time.
export function encodeStore(
  entries: Iterable<Entry> | AsyncIterable<Entry>,
  assets: Iterable<Asset> | AsyncIterable<Asset>
): AsyncIterable<Uint8Array> {
  async function* records(items: Iterable<Entry | Asset> | AsyncIterable<Entry | Asset>) {
    let comma = "";
    for await (const item of items) {
      yield Buffer.from(comma + JSON.stringify(item));
      comma = ",";
    }
  }
  async function* json() {
    yield Buffer.from('{"entries":[');
    yield* records(entries);
    yield Buffer.from('],"assets":[');
    yield* records(assets);
    yield Buffer.from("]}");
  }
  return Readable.from(json(), { objectMode: false }).compose(createGzip());
}

export async function decodeStore(body: AsyncIterable<Uint8Array>, graph: ContentGraph | Records) {
  const parser = new JSONParser({
    paths: ["$.entries.*", "$.assets.*"],
    keepStack: false,
    stringBufferSize: 65536
  });
  const pending: Array<{ entry: boolean; value: Entry | Asset }> = [];
  parser.onValue = ({ value, stack }) =>
    pending.push({ entry: stack[1]?.key === "entries", value: value as Entry | Asset });
  let writing = false;
  try {
    for await (const chunk of Readable.from(body, { objectMode: false }).compose(createGunzip())) {
      parser.write(chunk);
      writing = true;
      for (const item of pending) {
        if (item.entry) await graph.addEntry(item.value as Entry);
        else await graph.addAsset(item.value as Asset);
      }
      pending.length = 0;
      writing = false;
    }
    if (!parser.isEnded) parser.end();
    return true;
  } catch (error) {
    if (writing) throw error;
    // Never apply delta tokens to a partially decoded graph.
    graph.entries.clear();
    graph.assets.clear();
    return false;
  }
}
