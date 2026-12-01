import { eq } from "drizzle-orm";

import { failureLogger } from "@flagstage/config";
import { importRun, site, siteDomain, snapshot, type Database } from "@flagstage/db";
import { normalizeHostname } from "@flagstage/domains";
import {
  EDGE_KEY_PREFIX,
  failStalePublishRuns,
  readActivePublishRun,
  type LiveSync,
  type RedirectEdge
} from "@flagstage/publish";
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
  | { ok: true; cleanupFailures: number }
  | { ok: false; reason: "missing" | "importing" | "publishing" };

const DELETE_CONCURRENCY = 8;

function directory(prefix: string): string {
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

/** The hostname prefix key, redirect keys, and edge rule keys the viewer function reads for a host. */
function servesHost(key: string, hosts: string[]): boolean {
  const edge = Object.values(EDGE_KEY_PREFIX).find((prefix) => key.startsWith(prefix));
  const rest = edge ? key.slice(edge.length) : key;
  return hosts.some((host) => rest === host || rest.startsWith(`${host}/`));
}

/**
 * Delete a site and everything that hangs off it. Every table that points at
 * a site cascades from the site row, so one delete removes memberships, import
 * runs, snapshots, history, alerts, forms, and the rest.
 *
 * A site with an import that may still finish is refused rather than having
 * its task stopped: the task keeps writing to the site's storage and rows, and
 * a person can delete the site once the import ends or is reported dead. A
 * site with a publish that is still beating is refused for the same reason.
 *
 * Stored files are removed after the rows, one prefix at a time, and a failure
 * is counted and logged instead of undoing the delete. The live tree is
 * invalidated at the CDN when `invalidate` is given. With an edge store, the
 * site's hostname and custom domains are removed from it too, so the edge
 * stops serving their redirects and origin routes.
 */
export async function deleteSite(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  invalidate?: (sync: LiveSync) => Promise<void>;
  edge?: RedirectEdge;
  now?: number;
}): Promise<DeleteOutcome> {
  const { db, store, siteId } = input;
  const now = input.now ?? Date.now();
  const removed = await db.transaction(async (tx) => {
    // Locks are taken run rows first, site row second, the order a reap uses.
    await failStalePublishRuns(tx as unknown as Database, siteId, now);
    const rows = await tx.select().from(site).where(eq(site.id, siteId)).for("update").limit(1);
    const found = rows[0];
    if (!found) return "missing" as const;
    const runs = await tx.select().from(importRun).where(eq(importRun.siteId, siteId));
    if (hasLiveRun(runs, now)) return "importing" as const;
    if (await readActivePublishRun(tx as unknown as Database, siteId)) {
      return "publishing" as const;
    }
    const snapshots = await tx
      .select({ storagePrefix: snapshot.storagePrefix })
      .from(snapshot)
      .where(eq(snapshot.siteId, siteId));
    const domains = await tx
      .select({ hostname: siteDomain.hostname })
      .from(siteDomain)
      .where(eq(siteDomain.siteId, siteId));
    await tx.delete(site).where(eq(site.id, siteId));
    const hostnames = input.edge
      ? [input.edge.hostFor(found.slug), ...domains.map((row) => row.hostname)]
      : [];
    return {
      hosts: [...new Set(hostnames.map(normalizeHostname).filter(Boolean))],
      runIds: runs.map((run) => run.id),
      snapshotPrefixes: snapshots
        .map((item) => item.storagePrefix)
        .filter((prefix) => prefix.includes(siteId))
        .map(directory)
    };
  });
  if (typeof removed === "string") return { ok: false, reason: removed };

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

  const edgeStore = input.edge?.store;
  if (edgeStore && removed.hosts.length > 0) {
    await attempt("edge keys", async () => {
      const entries = await edgeStore.list();
      const deletes = entries
        .map((entry) => entry.key)
        .filter((key) => servesHost(key, removed.hosts));
      if (deletes.length > 0) await edgeStore.update({ puts: [], deletes });
    });
  }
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
