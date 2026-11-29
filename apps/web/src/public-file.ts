import {
  readOutputManifest,
  readPublicFile,
  type BlobStore,
  type OutputManifest,
  type StoredObject
} from "@flagstage/storage";

/**
 * A page loads its stylesheet, scripts and images through the same route, and
 * every one of those requests needs the manifest. It is the size of the site,
 * so it is held briefly instead of being read for each file.
 */
const MANIFEST_TTL_MS = 5_000;
const MANIFEST_CACHE_LIMIT = 32;
const cache = new Map<string, { at: number; manifest: OutputManifest | null }>();

export async function servePublicFile(
  store: BlobStore,
  storagePrefix: string,
  requestPath: string
): Promise<StoredObject | null> {
  const now = Date.now();
  let hit = cache.get(storagePrefix);
  if (!hit || now - hit.at >= MANIFEST_TTL_MS) {
    hit = { at: now, manifest: await readOutputManifest(store, storagePrefix) };
    cache.delete(storagePrefix);
    cache.set(storagePrefix, hit);
    while (cache.size > MANIFEST_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  return readPublicFile(store, storagePrefix, requestPath, hit.manifest);
}
