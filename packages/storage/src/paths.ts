// Ported from rera/flagstage packages/sites/src/domains/hostname.ts snapshotObjectPrefix @ 27a19bd0c040d40ce2356d6758bb7127657ab782

export function snapshotPrefix(siteId: string, snapshotId: string): string {
  return `snapshots/${siteId}/${snapshotId}/`;
}

export function mediaPrefix(siteId: string): string {
  return `media/${siteId}/`;
}

export function importPrefix(importId: string): string {
  return `imports/${importId}/`;
}

function prefixDir(storagePrefix: string): string {
  return storagePrefix.endsWith("/") ? storagePrefix : `${storagePrefix}/`;
}

/** Source files the editor changes, including include directives. */
export function sourcePrefix(storagePrefix: string): string {
  return `${prefixDir(storagePrefix)}src/`;
}

/** Public files. Preview, the live host, and CloudFront read this tree. */
export function outputPrefix(storagePrefix: string): string {
  return `${prefixDir(storagePrefix)}out/`;
}

/**
 * Content-addressed objects for one site. A source manifest names these keys,
 * so an unchanged file is stored once however many snapshots list it.
 */
export function blobPrefix(siteId: string): string {
  return `blobs/${siteId}/`;
}

export function blobKey(prefix: string, hash: string): string {
  return `${prefix}${hash.slice(0, 2)}/${hash}`;
}

/** Path to content hash for the editor source of one snapshot. Not part of the public tree. */
export function sourceManifestKey(storagePrefix: string): string {
  return `${prefixDir(storagePrefix)}.flagstage/source.json`;
}

/** Build manifest for one snapshot. Not part of the public tree. */
export function manifestKey(storagePrefix: string): string {
  return `${prefixDir(storagePrefix)}.flagstage/manifest.json`;
}

export function assertSafeKey(key: string): string {
  if (
    key.startsWith("/") ||
    key.includes("\\") ||
    key.split("/").some((part) => part === ".." || part === ".")
  ) {
    throw new Error("Unsafe storage key");
  }
  return key;
}
