import { eq, sql } from "drizzle-orm";

import type { Database } from "@flagstage/db";
import { site, snapshot } from "@flagstage/db";
import { diffManifests } from "@flagstage/sitebuild";
import {
  contentTypeForKey,
  livePendingKey,
  livePrefix,
  liveStateKey,
  mapLimit,
  outputObjectKey,
  readOutputManifest,
  type BlobStore
} from "@flagstage/storage";

import { writeAlertsFiles } from "./alerts";
import { LIVE_LOCK } from "./lock";
import { ensureOutput } from "./materialize";
import { runLivePluginPublish } from "./plugin-publish";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** How many live objects one sync writes at once. */
export const LIVE_SYNC_CONCURRENCY = 8;

/** What the live tree holds once a sync finished: the snapshot and its output manifest. */
export type LiveState = {
  version: 1;
  snapshotPrefix: string;
  files: Record<string, string>;
  downloads?: Record<string, string>;
};

export type LiveSync = {
  /** The prefix the hostname maps to. The same for every publish and rollback of the site. */
  publicPrefix: string;
  /** Keys written to the live tree. */
  changed: string[];
  /** Keys deleted from it. */
  removed: string[];
  /** No state was recorded, so the whole tree was written. */
  first: boolean;
  /** Objects were already under the live prefix before a first sync. */
  populated: boolean;
};

export async function readLiveState(store: BlobStore, siteId: string): Promise<LiveState | null> {
  const object = await store.get(liveStateKey(siteId));
  if (!object) return null;
  try {
    const parsed = JSON.parse(decoder.decode(object.body)) as Partial<LiveState>;
    if (
      parsed.version !== 1 ||
      typeof parsed.snapshotPrefix !== "string" ||
      !parsed.files ||
      typeof parsed.files !== "object" ||
      Array.isArray(parsed.files)
    ) {
      return null;
    }
    return {
      version: 1,
      snapshotPrefix: parsed.snapshotPrefix,
      files: parsed.files,
      downloads: parsed.downloads
    };
  } catch {
    return null;
  }
}

async function readPending(store: BlobStore, siteId: string): Promise<string[]> {
  const object = await store.get(livePendingKey(siteId));
  if (!object) return [];
  try {
    const parsed = JSON.parse(decoder.decode(object.body)) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * Make the live tree match a built snapshot by writing only the difference.
 *
 * The tree lives at one prefix, `live/<siteId>/`, whatever the snapshot is.
 * A publish copies the files whose hash changed and deletes the ones that
 * left. A rollback is the same call with an older snapshot. Pages that did
 * not change are not touched, so their CDN cache keys do not move.
 *
 * The tree is updated in place, so a visitor can see a mix of the old and the
 * new snapshot while a sync runs. Assets are written before pages and
 * deletions last, so a page never points at a file that is not there yet.
 * Before writing, the keys about to be touched are recorded. If the sync
 * stops part way, the next one rewrites those keys too and the tree converges.
 *
 * `settle` runs once the tree is written and before that record is cleared.
 * Pass the CDN invalidation: the keys are stable, so a failed invalidation
 * leaves old bytes cached, and a retry has to see those keys again.
 */
export async function syncLive(
  store: BlobStore,
  input: { siteId: string; storagePrefix: string },
  settle?: (sync: LiveSync) => Promise<void>
): Promise<LiveSync> {
  const prefix = livePrefix(input.siteId);
  const target = await readOutputManifest(store, input.storagePrefix);
  if (!target) throw new Error("The snapshot has not been built.");
  const state = await readLiveState(store, input.siteId);
  const interrupted = await readPending(store, input.siteId);
  const diff = diffManifests({ files: state?.files ?? {} }, { files: target.files });
  const touched = new Set<string>([...diff.changed, ...diff.removed, ...interrupted]);
  for (const key of [
    ...Object.keys(state?.downloads ?? {}),
    ...Object.keys(target.downloads ?? {})
  ])
    if (state?.downloads?.[key] !== target.downloads?.[key]) touched.add(key);
  let populated = state !== null;
  if (!state) {
    const existing = await store.list(prefix);
    populated = existing.length > 0;
    for (const item of existing) {
      const key = item.key.slice(prefix.length);
      if (key && !Object.hasOwn(target.files, key)) touched.add(key);
    }
  }
  const unchanged =
    state !== null && state.snapshotPrefix === input.storagePrefix && touched.size === 0;
  if (unchanged) {
    return { publicPrefix: prefix, changed: [], removed: [], first: false, populated };
  }

  const writes = [...touched].filter((key) => Object.hasOwn(target.files, key)).sort();
  const removals = [...touched].filter((key) => !Object.hasOwn(target.files, key)).sort();
  if (touched.size > 0) {
    await store.put(
      livePendingKey(input.siteId),
      encoder.encode(JSON.stringify([...touched].sort())),
      "application/json"
    );
  }
  const copy = (key: string) =>
    store.copy(outputObjectKey(input.storagePrefix, target, key), `${prefix}${key}`, {
      contentType: target.downloads?.[key] ?? contentTypeForKey(key)
    });
  await mapLimit(
    writes.filter((key) => !isPage(key)),
    LIVE_SYNC_CONCURRENCY,
    copy
  );
  await mapLimit(writes.filter(isPage), LIVE_SYNC_CONCURRENCY, copy);
  await mapLimit(removals, LIVE_SYNC_CONCURRENCY, (key) => store.delete(`${prefix}${key}`));
  const next: LiveState = {
    version: 1,
    snapshotPrefix: input.storagePrefix,
    files: target.files,
    downloads: target.downloads
  };
  await store.put(
    liveStateKey(input.siteId),
    encoder.encode(JSON.stringify(next)),
    "application/json"
  );
  const synced = {
    publicPrefix: prefix,
    changed: writes,
    removed: removals,
    first: !state,
    populated
  };
  if (settle) await settle(synced);
  if (touched.size > 0) await store.delete(livePendingKey(input.siteId));
  return synced;
}

function isPage(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

/**
 * Sync the live tree to the snapshot the site points at now.
 *
 * A publish or rollback moves the pointer first and syncs after, so two of
 * them can sync out of order and leave the tree on the snapshot the pointer
 * left. One sync per site runs at a time, and it reads the pointer once it
 * holds the lock, so the last sync always matches the pointer.
 */
export async function syncSiteLive(
  db: Database,
  store: BlobStore,
  siteId: string,
  settle?: (sync: LiveSync) => Promise<void>
): Promise<LiveSync> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LIVE_LOCK}, hashtext(${siteId}))`);
    const rows = await tx
      .select({ storagePrefix: snapshot.storagePrefix })
      .from(site)
      .innerJoin(snapshot, eq(snapshot.id, site.currentSnapshotId))
      .where(eq(site.id, siteId))
      .limit(1);
    const storagePrefix = rows[0]?.storagePrefix;
    if (!storagePrefix) throw new Error("The site has no published snapshot.");
    await ensureOutput({ store, siteId, storagePrefix });
    const synced = await syncLive(store, { siteId, storagePrefix }, settle);
    // A sync can remove the alerts files, because they are not part of a snapshot. Put them back.
    const alertKeys = await writeAlertsFiles(tx as unknown as Database, store, siteId);
    if (alertKeys.length > 0 && settle) {
      await settle({
        publicPrefix: synced.publicPrefix,
        changed: alertKeys,
        removed: [],
        first: false,
        populated: true
      });
    }
    await runLivePluginPublish({
      db: tx as unknown as Database,
      store,
      siteId,
      storagePrefix
    }).catch((error: unknown) => {
      console.warn(
        `[plugin-publish] site ${siteId} could not run: ${error instanceof Error ? error.message : "unknown error"}`
      );
    });
    return synced;
  });
}
