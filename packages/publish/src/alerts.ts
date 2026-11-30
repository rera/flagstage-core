import { randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";

import type { Database } from "@flagstage/db";
import { site, siteAlert } from "@flagstage/db";
import {
  ALERTS_PATH,
  ALERTS_SCHEMA_PATH,
  AlertError,
  alertStatus,
  alertsFile,
  alertsJsonSchema,
  parseAlert,
  serializeAlertsFile,
  type AlertInput,
  type SiteAlert
} from "@flagstage/plugins";
import { contentTypeForKey, livePrefix, type BlobStore } from "@flagstage/storage";

import { LIVE_LOCK } from "./lock";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type AlertRow = typeof siteAlert.$inferSelect;

export function toSiteAlert(row: AlertRow): SiteAlert {
  return {
    id: row.id,
    message: row.message,
    level: row.level === "warning" || row.level === "critical" ? row.level : "info",
    ...(row.href ? { href: row.href } : {}),
    ...(row.startsAt ? { startsAt: row.startsAt.toISOString() } : {}),
    ...(row.endsAt ? { endsAt: row.endsAt.toISOString() } : {})
  };
}

/** Every alert of a site, by start time, with the ones that have no start last. */
export async function listSiteAlerts(db: Database, siteId: string): Promise<SiteAlert[]> {
  const rows = await db
    .select()
    .from(siteAlert)
    .where(eq(siteAlert.siteId, siteId))
    .orderBy(asc(siteAlert.startsAt), asc(siteAlert.id));
  return rows.map(toSiteAlert);
}

/** The alerts showing on the site at `now`. */
export async function activeSiteAlerts(
  db: Database,
  siteId: string,
  now: Date = new Date()
): Promise<SiteAlert[]> {
  return (await listSiteAlerts(db, siteId)).filter((alert) => alertStatus(alert, now) === "active");
}

async function find(db: Database, siteId: string, id: string): Promise<AlertRow | undefined> {
  const rows = await db
    .select()
    .from(siteAlert)
    .where(and(eq(siteAlert.siteId, siteId), eq(siteAlert.id, id)))
    .limit(1);
  return rows[0];
}

function valuesOf(alert: SiteAlert) {
  return {
    message: alert.message,
    level: alert.level,
    href: alert.href ?? null,
    startsAt: alert.startsAt ? new Date(alert.startsAt) : null,
    endsAt: alert.endsAt ? new Date(alert.endsAt) : null
  };
}

/**
 * Add an alert. The same checks the plugin setting used to apply: a message, a
 * level, a safe link, and a window that ends after it starts. Without an `id`
 * one is made up. Throws {@link AlertError} for anything that is not valid.
 */
export async function createAlert(
  db: Database,
  input: { siteId: string; alert: Omit<AlertInput, "id"> & { id?: string }; actorUserId?: string }
): Promise<SiteAlert> {
  const alert = parseAlert({
    ...input.alert,
    id: input.alert.id || `alert-${randomUUID().slice(0, 8)}`
  });
  if (await find(db, input.siteId, alert.id)) {
    throw new AlertError(`An alert with the id "${alert.id}" already exists.`);
  }
  await db.insert(siteAlert).values({
    siteId: input.siteId,
    id: alert.id,
    ...valuesOf(alert),
    createdBy: input.actorUserId ?? null
  });
  return alert;
}

/** Change an alert. Fields not in `changes` keep their value, and an empty link or time clears it. */
export async function updateAlert(
  db: Database,
  input: { siteId: string; id: string; changes: Partial<Omit<AlertInput, "id">> }
): Promise<SiteAlert> {
  const row = await find(db, input.siteId, input.id);
  if (!row) throw new AlertError("That alert was not found.");
  const merged = { ...toSiteAlert(row), ...input.changes, id: row.id };
  const alert = parseAlert(merged);
  await db
    .update(siteAlert)
    .set({ ...valuesOf(alert), updatedAt: new Date() })
    .where(and(eq(siteAlert.siteId, input.siteId), eq(siteAlert.id, input.id)));
  return alert;
}

/**
 * End an alert now. One that is showing stops at this moment and stays in the
 * list as past. One that has not started is removed, because it never showed.
 */
export async function endAlert(
  db: Database,
  input: { siteId: string; id: string; now?: Date }
): Promise<"ended" | "removed"> {
  const now = input.now ?? new Date();
  const row = await find(db, input.siteId, input.id);
  if (!row) throw new AlertError("That alert was not found.");
  const status = alertStatus(toSiteAlert(row), now);
  if (status === "past") throw new AlertError("That alert has already ended.");
  if (status === "upcoming") {
    await db
      .delete(siteAlert)
      .where(and(eq(siteAlert.siteId, input.siteId), eq(siteAlert.id, input.id)));
    return "removed";
  }
  await db
    .update(siteAlert)
    .set({ endsAt: now, updatedAt: now })
    .where(and(eq(siteAlert.siteId, input.siteId), eq(siteAlert.id, input.id)));
  return "ended";
}

async function writeIfChanged(store: BlobStore, key: string, body: string): Promise<boolean> {
  const bytes = encoder.encode(body);
  const existing = await store.get(key);
  if (existing && decoder.decode(existing.body) === body) return false;
  await store.put(key, bytes, contentTypeForKey(key));
  return true;
}

/**
 * Write the alerts file and its schema into the site's live tree, and return
 * the live keys that changed. Nothing is written for a site that has not been
 * published, and a file whose bytes are the same is left alone, so its cache
 * entry does not move. The file is not part of a snapshot, which is why an
 * alert turns on and off without a publish.
 */
export async function writeAlertsFiles(
  db: Database,
  store: BlobStore,
  siteId: string,
  now: Date = new Date()
): Promise<string[]> {
  const rows = await db
    .select({ current: site.currentSnapshotId })
    .from(site)
    .where(eq(site.id, siteId))
    .limit(1);
  if (!rows[0]?.current) return [];
  const prefix = livePrefix(siteId);
  const alerts = await listSiteAlerts(db, siteId);
  const written: string[] = [];
  const files: Array<[string, string]> = [
    [ALERTS_PATH, serializeAlertsFile(alertsFile(alerts, now))],
    [ALERTS_SCHEMA_PATH, `${JSON.stringify(alertsJsonSchema())}\n`]
  ];
  for (const [path, body] of files) {
    if (await writeIfChanged(store, `${prefix}${path}`, body)) written.push(path);
  }
  return written;
}

/**
 * Publish the alerts of a site after a change to them. It takes the same lock
 * as a live sync, so it cannot write an older list over a newer one.
 */
export async function publishAlerts(
  db: Database,
  store: BlobStore,
  siteId: string,
  settle?: (sync: {
    publicPrefix: string;
    changed: string[];
    removed: string[];
    first: boolean;
    populated: boolean;
  }) => Promise<void>
): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LIVE_LOCK}, hashtext(${siteId}))`);
    const changed = await writeAlertsFiles(tx as unknown as Database, store, siteId);
    if (changed.length > 0 && settle) {
      await settle({
        publicPrefix: livePrefix(siteId),
        changed,
        removed: [],
        first: false,
        populated: true
      });
    }
    return changed;
  });
}
