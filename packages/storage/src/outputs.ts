import { collect, openStream } from "./streams";
import { contentTypeForKey } from "./content-type";
import { blobKey, manifestKey, outputPrefix } from "./paths";
import { resolveRequestPath } from "./resolve";
import type { BlobStore, StoredObject, StoredStream } from "./types";

/**
 * The public files of one snapshot: output key to sha256 of the built bytes.
 * `blobs` names the pool the bytes are stored in. A manifest without it is
 * from before outputs were shared: its bytes are a per-snapshot `out/` tree.
 */
export type OutputManifest = {
  files: Record<string, string>;
  blobs?: string;
  downloads?: Record<string, string>;
};

const decoder = new TextDecoder();

export async function readOutputManifest(
  store: BlobStore,
  storagePrefix: string
): Promise<OutputManifest | null> {
  const object = await store.get(manifestKey(storagePrefix));
  if (!object) return null;
  return parseOutputManifest(object.body);
}

export function parseOutputManifest(body: Uint8Array): OutputManifest | null {
  let parsed: { files?: unknown; blobs?: unknown; downloads?: unknown };
  try {
    parsed = JSON.parse(decoder.decode(body)) as {
      files?: unknown;
      blobs?: unknown;
      downloads?: unknown;
    };
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.files !== "object" || parsed.files === null) return null;
  if (Array.isArray(parsed.files)) return null;
  const files: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.files)) {
    if (typeof value !== "string") return null;
    files[key] = value;
  }
  if (parsed.blobs === undefined) return { files };
  if (typeof parsed.blobs !== "string" || !parsed.blobs.endsWith("/")) return null;
  const downloads = Object.fromEntries(
    Object.entries(parsed.downloads ?? {}).filter(
      ([key, type]) =>
        Object.hasOwn(files, key) && typeof type === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(type)
    )
  ) as Record<string, string>;
  return { files, blobs: parsed.blobs, ...(Object.keys(downloads).length ? { downloads } : {}) };
}

/** Where the built bytes of `key` are stored. */
export function outputObjectKey(
  storagePrefix: string,
  manifest: OutputManifest,
  key: string
): string {
  const hash = manifest.files[key];
  if (manifest.blobs && hash) return blobKey(manifest.blobs, hash);
  return `${outputPrefix(storagePrefix)}${key}`;
}

export async function readOutputFile(
  store: BlobStore,
  storagePrefix: string,
  manifest: OutputManifest,
  key: string
): Promise<StoredObject | null> {
  if (!Object.hasOwn(manifest.files, key)) return null;
  const object = await store.get(outputObjectKey(storagePrefix, manifest, key));
  if (!object) return null;
  return { body: object.body, contentType: manifest.downloads?.[key] ?? contentTypeForKey(key) };
}

/**
 * The file a visitor to this snapshot would get for `requestPath`, by the
 * same path rules as the CloudFront viewer-request function.
 * Pass the manifest when the caller already holds it. A snapshot with no
 * manifest, from before builds, is served from its root.
 */
export async function readPublicFile(
  store: BlobStore,
  storagePrefix: string,
  requestPath: string,
  known?: OutputManifest | null
): Promise<StoredObject | null> {
  const object = await openPublicFile(store, storagePrefix, requestPath, known);
  return object && { body: await collect(object.body), contentType: object.contentType };
}

export async function openPublicFile(
  store: BlobStore,
  storagePrefix: string,
  requestPath: string,
  known?: OutputManifest | null
): Promise<StoredStream | null> {
  const manifest = known === undefined ? await readOutputManifest(store, storagePrefix) : known;
  if (!manifest) {
    const root = storagePrefix.endsWith("/") ? storagePrefix : `${storagePrefix}/`;
    const resolved = resolveRequestPath(root, requestPath);
    return resolved.ok ? openStream(store, resolved.key) : null;
  }
  const resolved = resolveRequestPath("p/", requestPath);
  if (!resolved.ok) return null;

  const key = resolved.key.slice(2);
  if (!Object.hasOwn(manifest.files, key)) return null;
  const object = await openStream(store, outputObjectKey(storagePrefix, manifest, key));
  return object && { ...object, contentType: manifest.downloads?.[key] ?? contentTypeForKey(key) };
}
