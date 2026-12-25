import { openStream } from "./streams";
import { createHash } from "node:crypto";

import { contentTypeForKey } from "./content-type";
import { mapLimit } from "./limit";
import { blobKey, blobPrefix, sourceManifestKey, sourcePrefix } from "./paths";
import type { BlobStore, StoredObject } from "./types";

/** How many snapshot objects one read or write keeps in flight. */
export const SOURCE_CONCURRENCY = 8;

export type SourceEntry = {
  /** A non-page download at a route that resolves to index.html. */
  downloadType?: string;
  /** sha256 of the file bytes, lowercase hex. The blob lives at `blobKey(manifest.blobs, hash)`. */
  hash: string;
  size: number;
};

/**
 * The editor source of one snapshot: path to content hash. The bytes are
 * shared blobs, so a new snapshot stores only the files that changed and an
 * older snapshot stays readable for as long as its manifest and blobs do.
 */
export type SourceManifest = {
  version: 1;
  /** Blob prefix the hashes resolve under. Readers never need the site id. */
  blobs: string;
  files: Record<string, SourceEntry>;
  /** Facts about the tree as a whole that a snapshot carries to the next one. */
  meta?: Record<string, string>;
};

export type SourceCommit = {
  manifest: SourceManifest;
  fileCount: number;
  /** Size of the whole source tree, not only what was uploaded. */
  bytes: number;
  /** Blobs written by this commit. Files whose bytes were already stored are not counted. */
  uploaded: number;
  uploadedBytes: number;
};

const decoder = new TextDecoder();
const encoder = new TextEncoder();

export function hashBytes(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

export function isSafeSourcePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  return !path.split("/").some((part) => part === "" || part === "." || part === "..");
}

/**
 * The manifest stored for a snapshot, or null when it has none (a snapshot
 * from before manifests, or a prefix that was never written). A manifest that
 * exists and cannot be read throws: treating it as empty would let the next
 * edit publish a site with no files.
 */
export async function readSourceManifest(
  store: BlobStore,
  storagePrefix: string
): Promise<SourceManifest | null> {
  const object = await store.get(sourceManifestKey(storagePrefix));
  if (!object) return null;
  const parsed = parseSourceManifest(object.body);
  if (!parsed) throw new Error(`Snapshot manifest is unreadable: ${storagePrefix}`);
  return parsed;
}

export function parseSourceManifest(body: Uint8Array): SourceManifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(body));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { version?: unknown; blobs?: unknown; files?: unknown; meta?: unknown };
  if (record.version !== 1 || typeof record.blobs !== "string" || !record.blobs.endsWith("/")) {
    return null;
  }
  if (!record.files || typeof record.files !== "object" || Array.isArray(record.files)) return null;
  const files: Record<string, SourceEntry> = {};
  for (const [path, value] of Object.entries(record.files)) {
    if (!isSafeSourcePath(path) || !value || typeof value !== "object") return null;
    const entry = value as { hash?: unknown; size?: unknown };
    if (typeof entry.hash !== "string" || !/^[0-9a-f]{64}$/.test(entry.hash)) return null;
    if (typeof entry.size !== "number" || !Number.isInteger(entry.size) || entry.size < 0) {
      return null;
    }
    files[path] = { hash: entry.hash, size: entry.size };
    if (typeof value.downloadType === "string") files[path].downloadType = value.downloadType;
  }
  const meta = parseMeta(record.meta);
  if (meta === null) return null;
  return meta
    ? { version: 1, blobs: record.blobs, files, meta }
    : { version: 1, blobs: record.blobs, files };
}

function parseMeta(value: unknown): Record<string, string> | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const meta: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") return null;
    meta[key] = item;
  }
  return meta;
}

/** Verify the actual bytes before making a reference visible. */
export async function* verifiedChunks(store: BlobStore, ref: SourceEntry & { key: string }) {
  const object = await openStream(store, ref.key);
  if (!object) throw new Error("Snapshot object is missing: " + ref.key);
  const digest = createHash("sha256");
  let size = 0;
  for await (const chunk of object.body) {
    size += chunk.byteLength;
    if (size > ref.size) throw new Error("Snapshot object does not match its size: " + ref.key);
    digest.update(chunk);
    yield chunk;
  }
  if (size !== ref.size || digest.digest("hex") !== ref.hash)
    throw new Error("Snapshot object does not match its hash or size: " + ref.key);
}

/**
 * Store a whole source tree as a snapshot. Files the parent already lists
 * with the same bytes are not uploaded again, and a path the parent lists
 * that is missing from `files` is dropped from the new manifest.
 *
 * Pass the parent manifest when there is one. A null parent uploads every
 * file, which is also how a snapshot that predates manifests is carried over:
 * the first edit on top of it stores the full tree once.
 */
export async function commitSourceTree(
  store: BlobStore,
  input: {
    siteId: string;
    storagePrefix: string;
    parent: SourceManifest | null;
    references?: ReadonlyMap<string, SourceEntry & { key: string }>;
    files: ReadonlyMap<string, Uint8Array>;
    meta?: Record<string, string>;
  }
): Promise<SourceCommit> {
  return commit(store, input, input.files, null);
}

/**
 * Store a snapshot as its parent plus a set of changes. Only the upserted
 * files are read and hashed, so the cost follows the edit and not the site.
 * `meta` replaces the parent's when given and is carried over when not.
 */
export async function commitSourceDelta(
  store: BlobStore,
  input: {
    siteId: string;
    storagePrefix: string;
    parent: SourceManifest;
    references?: ReadonlyMap<string, SourceEntry & { key: string }>;
    upserts: ReadonlyMap<string, Uint8Array>;
    removals?: Iterable<string>;
    meta?: Record<string, string>;
  }
): Promise<SourceCommit> {
  return commit(store, { ...input, meta: input.meta ?? input.parent.meta }, input.upserts, {
    parent: input.parent,
    removals: new Set(input.removals ?? [])
  });
}

async function commit(
  store: BlobStore,
  input: {
    siteId: string;
    storagePrefix: string;
    parent: SourceManifest | null;
    references?: ReadonlyMap<string, SourceEntry & { key: string }>;
    meta?: Record<string, string>;
  },
  upserts: ReadonlyMap<string, Uint8Array>,
  delta: { parent: SourceManifest; removals: ReadonlySet<string> } | null
): Promise<SourceCommit> {
  const blobs = blobPrefix(input.siteId);
  const stored = new Set<string>();
  if (input.parent && input.parent.blobs === blobs) {
    for (const entry of Object.values(input.parent.files)) stored.add(entry.hash);
  }
  const files: Record<string, SourceEntry> = {};
  if (delta) {
    for (const [path, entry] of Object.entries(delta.parent.files)) {
      if (!delta.removals.has(path)) files[path] = entry;
    }
  }
  const pending = new Map<string, Uint8Array>();
  for (const [path, body] of upserts) {
    if (!isSafeSourcePath(path)) throw new Error(`Unsafe snapshot path: ${path}`);
    const hash = hashBytes(body);
    files[path] = { hash, size: body.byteLength };
    if (!stored.has(hash) && !pending.has(hash)) pending.set(hash, body);
  }

  let uploadedBytes = 0;
  let copied = 0;
  await mapLimit(
    [...(input.references ?? [])],
    SOURCE_CONCURRENCY,
    async ([path, { key, hash, size, downloadType }]) => {
      if (
        !isSafeSourcePath(path) ||
        !/^[0-9a-f]{64}$/.test(hash) ||
        !Number.isSafeInteger(size) ||
        size < 0
      )
        throw new Error("Invalid source reference");
      if (upserts.has(path)) return;
      files[path] = { hash, size, ...(downloadType ? { downloadType } : {}) };
      if (stored.has(hash) || pending.has(hash)) return;
      stored.add(hash);
      const target = blobKey(blobs, hash);
      for await (const _chunk of verifiedChunks(store, { key, hash, size })) {
        // Verify before copying into the shared pool.
      }
      if (key === target) return;
      await store.copy(key, target, { contentType: "application/octet-stream" });
      uploadedBytes += size;
      copied++;
    }
  );
  await mapLimit([...pending], SOURCE_CONCURRENCY, async ([hash, body]) => {
    await store.put(blobKey(blobs, hash), body, "application/octet-stream");
    uploadedBytes += body.byteLength;
  });
  const sorted: Record<string, SourceEntry> = {};
  for (const path of Object.keys(files).sort()) {
    const entry = files[path];
    if (entry) sorted[path] = entry;
  }
  const manifest: SourceManifest = {
    version: 1,
    blobs,
    files: sorted,
    ...(input.meta ? { meta: input.meta } : {})
  };
  await store.put(
    sourceManifestKey(input.storagePrefix),
    encoder.encode(JSON.stringify(manifest)),
    "application/json"
  );
  let bytes = 0;
  for (const entry of Object.values(sorted)) bytes += entry.size;
  return {
    manifest,
    fileCount: Object.keys(sorted).length,
    bytes,
    uploaded: pending.size + copied,
    uploadedBytes
  };
}

/**
 * The manifest of a snapshot, writing one first for a snapshot stored as a
 * `src/` tree. The tree is read once, its files become blobs, and the
 * manifest is stored beside it, so the next call is a single read. The
 * original `src/` objects are left where they are.
 */
export async function loadSourceManifest(
  store: BlobStore,
  input: { siteId: string; storagePrefix: string; persistLegacy?: boolean }
): Promise<SourceManifest> {
  const existing = await readSourceManifest(store, input.storagePrefix);
  if (existing) return existing;
  const source = await openSource(store, input.storagePrefix);
  const blobs = blobPrefix(input.siteId);
  const entries: Record<string, SourceEntry> = {};
  const seen = new Set<string>();
  await mapLimit([...source.refs.values()], SOURCE_CONCURRENCY, async (ref) => {
    const { path } = ref;
    const object = await openStream(store, ref.key);
    if (!object) throw new Error("Snapshot object is missing: " + ref.key);
    const digest = createHash("sha256");
    let size = 0;
    for await (const chunk of object.body) {
      digest.update(chunk);
      size += chunk.length;
    }
    if (size !== ref.size) throw new Error("Incomplete snapshot object: " + ref.key);
    const hash = digest.digest("hex");
    entries[path] = { hash, size };
    if (seen.has(hash)) return;
    seen.add(hash);
    await store.copy(ref.key, blobKey(blobs, hash), { contentType: "application/octet-stream" });
  });
  const files: Record<string, SourceEntry> = {};
  for (const path of Object.keys(entries).sort()) {
    const entry = entries[path];
    if (entry) files[path] = entry;
  }
  const manifest: SourceManifest = { version: 1, blobs, files };
  if (input.persistLegacy === false) return manifest;
  await store.put(
    sourceManifestKey(input.storagePrefix),
    encoder.encode(JSON.stringify(manifest)),
    "application/json"
  );
  return manifest;
}

export type SourceFileRef = {
  path: string;
  size: number;
  key: string;
  contentType: string;
  /** The hash a manifest lists. A read whose bytes do not match it fails. */
  hash?: string;
};

export type OpenSource = {
  /** The manifest, or null for a snapshot stored as a plain `src/` tree. */
  manifest: SourceManifest | null;
  refs: Map<string, SourceFileRef>;
  get(path: string): Promise<StoredObject | null>;
};

/**
 * Open the source of one snapshot, whatever layout it has.
 * A manifest snapshot costs one request. A snapshot from before manifests is
 * listed from `src/`, after root files have been copied there.
 */
export async function openSource(store: BlobStore, storagePrefix: string): Promise<OpenSource> {
  const manifest = await readSourceManifest(store, storagePrefix);
  if (manifest) return sourceFromManifest(store, manifest);
  const refs = new Map<string, SourceFileRef>();
  await ensureSourceLayout(store, storagePrefix);
  const prefix = sourcePrefix(storagePrefix);
  for (const item of await store.list(prefix)) {
    const path = item.key.slice(prefix.length);
    if (!path || path.endsWith("/") || !isSafeSourcePath(path)) continue;
    refs.set(path, { path, size: item.size, key: item.key, contentType: contentTypeForKey(path) });
  }
  // Every snapshot is written with source. None at all means its manifest or
  // its whole prefix is gone, and reading that as an empty site would let the
  // next edit store and publish a site with no files.
  if (refs.size === 0) throw new Error(`Snapshot has no source: ${storagePrefix}`);
  return openRefs(store, null, refs);
}

/** A manifest already in hand, opened without reading it again. */
export function sourceFromManifest(store: BlobStore, manifest: SourceManifest): OpenSource {
  const refs = new Map<string, SourceFileRef>();
  for (const [path, entry] of Object.entries(manifest.files)) {
    refs.set(path, {
      path,
      size: entry.size,
      key: blobKey(manifest.blobs, entry.hash),
      hash: entry.hash,
      contentType: entry.downloadType ?? contentTypeForKey(path)
    });
  }
  return openRefs(store, manifest, refs);
}

function openRefs(
  store: BlobStore,
  manifest: SourceManifest | null,
  refs: Map<string, SourceFileRef>
): OpenSource {
  return {
    manifest,
    refs,
    async get(path) {
      const ref = refs.get(path);
      if (!ref) return null;
      const object = await store.get(ref.key);
      if (!object) throw new Error(`Snapshot object is missing: ${ref.key}`);
      if (ref.hash && hashBytes(object.body) !== ref.hash) {
        throw new Error(`Snapshot object does not match its hash: ${ref.key}`);
      }
      return { body: object.body, contentType: ref.contentType };
    }
  };
}

/**
 * Visit every source file. At most `SOURCE_CONCURRENCY` bodies are in memory
 * at once, so a caller that writes each file to disk stays flat on a big site.
 */
export async function forEachSourceFile(
  store: BlobStore,
  storagePrefix: string,
  visit: (path: string, body: Uint8Array) => void | Promise<void>
): Promise<void> {
  const source = await openSource(store, storagePrefix);
  await mapLimit([...source.refs.keys()], SOURCE_CONCURRENCY, async (path) => {
    const object = await source.get(path);
    if (object) await visit(path, object.body);
  });
}

export async function readSourceFiles(
  store: BlobStore,
  storagePrefix: string,
  keep?: (path: string) => boolean
): Promise<Map<string, Uint8Array>> {
  const source = await openSource(store, storagePrefix);
  const files = new Map<string, Uint8Array>();
  const wanted = [...source.refs.keys()].filter((path) => !keep || keep(path));
  await mapLimit(wanted, SOURCE_CONCURRENCY, async (path) => {
    const object = await source.get(path);
    if (object) files.set(path, object.body);
  });
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Copy a snapshot stored with files at the prefix root into `src/`.
 * Only files not already in `src/` are copied, so a copy that stopped part way
 * finishes on the next call instead of leaving a partial tree. Legacy objects
 * stay where they are, so a hostname still pointed at the old prefix keeps working.
 */
export async function ensureSourceLayout(store: BlobStore, storagePrefix: string): Promise<void> {
  const normalized = storagePrefix.endsWith("/") ? storagePrefix : `${storagePrefix}/`;
  const source = sourcePrefix(normalized);
  const listed = await store.list(normalized);
  const copied = new Set(
    listed.filter((item) => item.key.startsWith(source)).map((item) => item.key)
  );
  for (const item of listed) {
    const relative = item.key.slice(normalized.length);
    if (!relative || relative.endsWith("/")) continue;
    if (
      relative.startsWith("src/") ||
      relative.startsWith("out/") ||
      relative.startsWith(".flagstage/")
    ) {
      continue;
    }
    if (copied.has(`${source}${relative}`)) continue;
    await store.copy(item.key, `${source}${relative}`);
  }
}
