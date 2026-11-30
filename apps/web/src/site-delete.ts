import { eq } from "drizzle-orm";

import { failureLogger } from "@flagstage/config";
import { importRun, site, snapshot, type Database } from "@flagstage/db";
import type { LiveSync } from "@flagstage/publish";
import {
  blobPrefix,
  embedCacheKey,
  importPrefix,
  livePendingKey,
  livePrefix,
  liveStateKey,
  mapLimit,
  mediaPrefix,
  pluginStateKey,
  snapshotPrefix,
  type BlobStore
} from "@flagstage/storage";

import { hasLiveRun } from "./import-retry";

export type DeleteOutcome =
  { ok: true; cleanupFailures: number } | { ok: false; reason: "missing" | "importing" };

const DELETE_CONCURRENCY = 8;

function directory(prefix: string): string {
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

/**
 * Delete a site and everything that hangs off it. Every table that points at
 * a site cascades from the site row, so one delete removes memberships, import
 * runs, snapshots, history, alerts, forms, and the rest.
 *
 * A site with an import that may still finish is refused rather than having
 * its task stopped: the task keeps writing to the site's storage and rows, and
 * a person can delete the site once the import ends or is reported dead.
 *
 * Stored files are removed after the rows, one prefix at a time, and a failure
 * is counted and logged instead of undoing the delete. The live tree is
 * invalidated at the CDN when `invalidate` is given.
 */
export async function deleteSite(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  invalidate?: (sync: LiveSync) => Promise<void>;
  now?: number;
}): Promise<DeleteOutcome> {
  const { db, store, siteId } = input;
  const removed = await db.transaction(async (tx) => {
    const rows = await tx.select().from(site).where(eq(site.id, siteId)).for("update").limit(1);
    if (!rows[0]) return "missing" as const;
    const runs = await tx.select().from(importRun).where(eq(importRun.siteId, siteId));
    if (hasLiveRun(runs, input.now ?? Date.now())) return "importing" as const;
    const snapshots = await tx
      .select({ storagePrefix: snapshot.storagePrefix })
      .from(snapshot)
      .where(eq(snapshot.siteId, siteId));
    await tx.delete(site).where(eq(site.id, siteId));
    return {
      runIds: runs.map((run) => run.id),
      snapshotPrefixes: snapshots
        .map((item) => item.storagePrefix)
        .filter((prefix) => prefix.includes(siteId))
        .map(directory)
    };
  });
  if (removed === "missing" || removed === "importing") return { ok: false, reason: removed };

  const log = failureLogger("web");
  let cleanupFailures = 0;
  const attempt = async (what: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      cleanupFailures += 1;
      log.warn({ err: error, siteId, what }, "could not remove a deleted site's files");
    }
  };
  const clear = async (prefix: string) => {
    const objects = await store.list(prefix);
    await mapLimit(objects, DELETE_CONCURRENCY, (object) => store.delete(object.key));
  };

  const live = livePrefix(siteId);
  await attempt("live", async () => {
    const objects = await store.list(live);
    await mapLimit(objects, DELETE_CONCURRENCY, (object) => store.delete(object.key));
    if (input.invalidate && objects.length > 0) {
      await input.invalidate({
        publicPrefix: live,
        changed: [],
        removed: objects.map((object) => object.key.slice(live.length)),
        first: false,
        populated: true
      });
    }
  });
  const prefixes = [
    snapshotPrefix(siteId, "").slice(0, -1),
    mediaPrefix(siteId),
    blobPrefix(siteId),
    pluginStateKey(siteId, "").slice(0, -".json".length),
    ...removed.snapshotPrefixes,
    ...removed.runIds.map(importPrefix)
  ];
  for (const prefix of [...new Set(prefixes)]) await attempt(prefix, () => clear(prefix));
  for (const key of [liveStateKey(siteId), livePendingKey(siteId), embedCacheKey(siteId)]) {
    await attempt(key, () => store.delete(key));
  }
  return { ok: true, cleanupFailures };
}
