import { loadConfig, createLogger, emitFailure } from "@flagstage/config";
import { migrateWithLock, createDb, getDb } from "@flagstage/db";
import { bootstrapAdmin } from "@flagstage/auth";
import { syncOrganization } from "@flagstage/core";
import { rollupStored } from "@flagstage/analytics";
import { publicDnsLookup, recheckDueDomains, selectDomainsDriver } from "@flagstage/domains";
import {
  ensurePlugins,
  RedirectMapError,
  recentPublishedSchedules,
  redirectEdge,
  runDueSchedules,
  syncScheduleHost
} from "@flagstage/publish";
import { createBlobStore } from "@flagstage/storage";

let started = false;
const syncedEdge = new Set<string>();

export async function boot(): Promise<void> {
  if (started) return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const config = loadConfig();
  const log = createLogger(config, "web");
  await migrateWithLock(config.DATABASE_URL);
  await ensurePlugins()
    .then((plugins) => {
      if (plugins.length > 0) {
        log.info({ config: config.productPath, plugins }, "site plugins loaded");
      }
    })
    .catch((error: unknown) => {
      log.error({ err: error }, "site plugins did not load");
    });
  {
    const { db, pool } = createDb(config.DATABASE_URL);
    if (config.product) {
      await syncOrganization(db, { name: config.product.orgName, domain: config.product.domain });
    }
    await bootstrapAdmin(db, { email: config.product?.adminEmail, appUrl: config.APP_URL }, log);
    await pool.end();
  }
  if (!process.env.PUBLISH_TASK_DEFINITION) {
    setInterval(() => void maintenance(), 10 * 60 * 1000);
    setInterval(() => void tickSchedules(), 5_000);
    void tickSchedules();
  }
  started = true;
  log.info("web boot complete");
}

export async function maintenance() {
  const current = loadConfig();
  const db = getDb(current.DATABASE_URL);
  const log = createLogger(current, "web");
  await rollupStored(db).catch((err: unknown) => log.error({ err }, "analytics rollup failed"));
  const driver = await selectDomainsDriver(current);
  await recheckDueDomains(db, publicDnsLookup(), new Date(), async (row) => {
    if (!row.cloudfrontTenantId || current.DOMAINS_DRIVER !== "cloudfront-tenants") return null;
    return driver.read(row.cloudfrontTenantId, row.hostname);
  }).catch((err: unknown) => log.error({ err }, "domain checks failed"));
}

export async function tickSchedules() {
  const current = loadConfig();
  const log = createLogger(current, "web");
  const db = getDb(current.DATABASE_URL);
  const edge = redirectEdge(current);
  const store = createBlobStore(current);
  const applied = await runDueSchedules(db, new Date(), store, edge).catch((error: unknown) => {
    emitFailure(log, "publish", { err: error }, "scheduled publish failed");
    return [] as string[];
  });
  const pending = new Map<string, string>();
  for (const id of applied) pending.set(id, `applied:${id}`);
  const recent = await recentPublishedSchedules(
    db,
    new Date(Date.now() - 24 * 60 * 60 * 1000)
  ).catch((err: unknown) => {
    emitFailure(log, "publish", { err }, "could not list recent schedules");
    return [];
  });
  for (const row of recent) pending.set(row.id, `${row.id}:${row.updatedAt.getTime()}`);
  for (const [id, token] of pending) {
    if (syncedEdge.has(token)) continue;
    try {
      // A fresh maintenance task has no in-memory history. Only checkpoint
      // after both the live files and edge rules have been synchronized.
      const key = `maintenance/schedules/${id}`;
      if (process.env.MAINTENANCE_TASK) {
        const saved = await store.get(key);
        if (saved && Buffer.from(saved.body).toString() === token) continue;
      }
      await syncScheduleHost(db, id);
      if (process.env.MAINTENANCE_TASK) await store.put(key, Buffer.from(token));
      syncedEdge.add(token);
    } catch (error) {
      const text =
        error instanceof Error ? error.message : "scheduled publish did not update the edge";
      emitFailure(log, "publish", { err: error, scheduleId: id }, text);
      if (error instanceof RedirectMapError) syncedEdge.add(token);
    }
  }
}
