import { EDGE_FILE, parseEdgeRules, resolveEdge, type EdgeAction } from "@flagstage/plugins";
import type { BlobStore } from "@flagstage/storage";

import { servePublicFile } from "./public-file";

const decoder = new TextDecoder();
const cache = new Map<string, { at: number; rules: ReturnType<typeof parseEdgeRules> }>();
const TTL_MS = 5_000;

/**
 * The edge rules a snapshot's build emitted, applied to one request. The app's
 * preview and live-preview routes serve static files, so they honor the same
 * rules a hosting layer would: query-string page URLs, rewrites, redirects.
 */
export async function edgeActionFor(
  store: BlobStore,
  storagePrefix: string,
  request: Request,
  requestPath: string
): Promise<EdgeAction | null> {
  let hit = cache.get(storagePrefix);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    const object = await servePublicFile(store, storagePrefix, `/${EDGE_FILE}`);
    hit = { at: Date.now(), rules: object ? parseEdgeRules(decoder.decode(object.body)) : [] };
    if (cache.size > 200) cache.clear();
    cache.set(storagePrefix, hit);
  }
  if (hit.rules.length === 0) return null;
  return resolveEdge(hit.rules, requestPath, new URL(request.url).searchParams);
}
