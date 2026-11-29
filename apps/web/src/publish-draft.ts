import { emitFailure, failureLogger, loadConfig } from "@flagstage/config";
import { can, type Principal } from "@flagstage/core";
import { site, snapshot } from "@flagstage/db";
import { eq } from "drizzle-orm";
import { cloudfrontKeyValueStore, writeHostPrefix } from "@flagstage/domains";
import {
  assertEdgeRulesFit,
  ensureOutput,
  invalidateLive as invalidateSync,
  notePublishChecks,
  publishRedirects,
  recordPublish,
  redirectEdge,
  reviewStoredPublish,
  swapLive,
  syncEdgeRules,
  syncSiteLive,
  writeHostMap,
  type LiveSync
} from "@flagstage/publish";
import { createBlobStore } from "@flagstage/storage";

import { database } from "./guard";

export function liveHost(slug: string) {
  const config = loadConfig();
  const domain = config.NODE_ENV === "production" ? config.product?.domain : undefined;
  return domain ? `${slug}.${domain}` : `${slug}.localhost`;
}

async function publishHostMap(
  host: string | undefined,
  prefix: string | undefined,
  siteId: string
) {
  if (!host || !prefix) return;
  const config = loadConfig();
  if (config.HOSTMAP_DRIVER !== "cloudfront-kvs" || !config.CLOUDFRONT_KVS_ARN) return;
  await writeHostPrefix(cloudfrontKeyValueStore(config.CLOUDFRONT_KVS_ARN), host, prefix);
  const edge = redirectEdge(config);
  if (edge.store) {
    await syncEdgeRules({
      db: database(),
      blob: createBlobStore(config),
      siteId,
      host,
      prefix,
      store: edge.store
    });
  }
}

/** The edge rule limit check to run before a site goes live, when publish writes the key value store. */
export function edgeRulesCheck(siteId: string, host: string) {
  const config = loadConfig();
  if (!redirectEdge(config).store) return undefined;
  return (storagePrefix: string) =>
    assertEdgeRulesFit({
      db: database(),
      blob: createBlobStore(config),
      siteId,
      host,
      storagePrefix
    });
}

async function publishEdgeRedirects(siteId: string, host: string) {
  const edge = redirectEdge(loadConfig());
  if (!edge.store) return;
  await publishRedirects({ db: database(), siteId, host, store: edge.store });
}

async function invalidateLive(sync: LiveSync) {
  await invalidateSync({ distributionId: loadConfig().CLOUDFRONT_DISTRIBUTION_ID, sync });
}

export async function publishDraftFor(input: {
  principal: Principal;
  siteId: string;
  snapshotId: string;
}): Promise<"ok" | "denied" | "failed"> {
  const db = database();
  const rows = await db.select().from(site).where(eq(site.id, input.siteId)).limit(1);
  const found = rows[0];
  if (
    !found ||
    !can(input.principal, "site.publish", { accountId: found.accountId, siteId: found.id })
  ) {
    return "denied";
  }
  const snaps = await db.select().from(snapshot).where(eq(snapshot.id, input.snapshotId)).limit(1);
  if (!found.currentSnapshotId || !snaps[0] || found.draftSnapshotId !== input.snapshotId) {
    return "failed";
  }
  const previous = await db
    .select()
    .from(snapshot)
    .where(eq(snapshot.id, found.currentSnapshotId))
    .limit(1);
  const config = loadConfig();
  try {
    const store = createBlobStore(config);
    await ensureOutput({
      store,
      siteId: input.siteId,
      storagePrefix: snaps[0].storagePrefix,
      previousStoragePrefix: previous[0]?.storagePrefix
    });
    const checks = await reviewStoredPublish({
      store,
      storagePrefix: snaps[0].storagePrefix,
      previousStoragePrefix: previous[0]?.storagePrefix,
      mode: "later"
    });
    await notePublishChecks(db, input.siteId, checks);
    await edgeRulesCheck(input.siteId, liveHost(found.slug))?.(snaps[0].storagePrefix);
    await publishEdgeRedirects(input.siteId, liveHost(found.slug));
    const swapped = await swapLive(db, input.siteId, found.currentSnapshotId, input.snapshotId);
    if (!swapped) {
      emitFailure(failureLogger("web"), "publish", { siteId: input.siteId }, "publish failed");
      return "failed";
    }
    await recordPublish({
      db,
      siteId: input.siteId,
      fromSnapshotId: found.currentSnapshotId,
      toSnapshotId: input.snapshotId,
      actorUserId: input.principal.id,
      kind: "publish"
    });
    const live = await syncSiteLive(db, store, input.siteId, invalidateLive);
    writeHostMap(`${config.FS_STORAGE_DIR}/hostmap.json`, liveHost(found.slug), live.publicPrefix);
    await publishHostMap(liveHost(found.slug), live.publicPrefix, input.siteId);
    return "ok";
  } catch (error) {
    emitFailure(
      failureLogger("web"),
      "publish",
      { err: error, siteId: input.siteId },
      "publish failed"
    );
    throw error;
  }
}
