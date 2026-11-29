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

/**
 * The tree CloudFront serves for a site. It is the same prefix for every
 * publish and rollback: a publish changes only the files that differ, so the
 * cache key of a page that did not change does not move.
 */
export function livePrefix(siteId: string): string {
  return `live/${siteId}/`;
}

/** What the live tree holds, so the next publish can write only the difference. Outside the served prefix. */
export function liveStateKey(siteId: string): string {
  return `live-state/${siteId}.json`;
}

/** Keys a live update may have half-applied. Present only while an update runs or after one failed. */
export function livePendingKey(siteId: string): string {
  return `live-state/${siteId}.pending.json`;
}

/**
 * What a plugin's publish hook kept for one site: its state, and the outcome of
 * its last run. Outside the served prefix.
 */
export function pluginStateKey(siteId: string, pluginId: string): string {
  return `plugin-state/${siteId}/${pluginId}.json`;
}

/**
 * What publish learned from oEmbed services for one site, so a later publish
 * does not ask again. Outside the served prefix.
 */
export function embedCacheKey(siteId: string): string {
  return `embed-cache/${siteId}.json`;
}

/** What a build kept for the next one: include and listing facts. Not part of the public tree. */
export function buildIndexKey(storagePrefix: string): string {
  return `${prefixDir(storagePrefix)}.flagstage/build-index.json`;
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
