import { loadConfig } from "@flagstage/config";
import { cloudfrontKeyValueStore, writeHostPrefix } from "@flagstage/domains";
import {
  assertEdgeRulesFit,
  invalidateLive as invalidateSync,
  publishRedirects,
  redirectEdge,
  syncEdgeRules,
  type LiveSync
} from "@flagstage/publish";
import { createBlobStore } from "@flagstage/storage";

import { database } from "./guard";

export function liveHost(slug: string) {
  const config = loadConfig();
  const domain = config.NODE_ENV === "production" ? config.product?.domain : undefined;
  return domain ? `${slug}.${domain}` : `${slug}.localhost`;
}

export async function publishHostMap(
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

export async function publishEdgeRedirects(siteId: string, host: string) {
  const edge = redirectEdge(loadConfig());
  if (!edge.store) return;
  await publishRedirects({ db: database(), siteId, host, store: edge.store });
}

export async function invalidateLive(sync: LiveSync) {
  await invalidateSync({ distributionId: loadConfig().CLOUDFRONT_DISTRIBUTION_ID, sync });
}
