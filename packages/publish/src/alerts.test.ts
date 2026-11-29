import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, site, snapshot, type Database } from "@flagstage/db";
import * as schema from "@flagstage/db";
import { AlertError } from "@flagstage/plugins";
import {
  CountingBlobStore,
  MemoryBlobStore,
  commitSourceTree,
  livePrefix,
  type BlobStore
} from "@flagstage/storage";

import {
  activeSiteAlerts,
  createAlert,
  endAlert,
  listSiteAlerts,
  publishAlerts,
  updateAlert,
  writeAlertsFiles
} from "./alerts";
import { syncSiteLive } from "./live";
import { materializeOutput } from "./materialize";

const text = new TextEncoder();
const decode = new TextDecoder();

async function database() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0002_email_password.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0012_site_alerts.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) await client.exec(statement.trim());
    }
  }
  return drizzle(client, { schema }) as unknown as Database;
}

async function fixture(db: Database, store: BlobStore, published: boolean) {
  const accountId = randomUUID();
  const siteId = randomUUID();
  const snapshotId = randomUUID();
  const storagePrefix = `snapshots/${siteId}/${snapshotId}/`;
  await db
    .insert(account)
    .values({ id: accountId, name: "Acme", slug: `acme-${accountId.slice(0, 8)}` });
  await db.insert(site).values({
    id: siteId,
    accountId,
    name: "Docs",
    slug: `docs-${siteId.slice(0, 8)}`,
    status: "live"
  });
  await db.insert(snapshot).values({ id: snapshotId, siteId, kind: "publish", storagePrefix });
  await commitSourceTree(store, {
    siteId,
    storagePrefix,
    parent: null,
    files: new Map([["index.html", text.encode("<html><head></head><body>Hi</body></html>")]])
  });
  await materializeOutput({ store, siteId, storagePrefix });
  if (published) {
    await db.update(site).set({ currentSnapshotId: snapshotId }).where(eq(site.id, siteId));
  }
  return { siteId };
}

async function live(store: BlobStore, siteId: string, path: string) {
  const object = await store.get(`${livePrefix(siteId)}${path}`);
  return object ? decode.decode(object.body) : null;
}

describe("alerts", () => {
  it("creates, lists, changes, and ends an alert", async () => {
    const db = await database();
    const { siteId } = await fixture(db, new MemoryBlobStore(), true);
    const now = new Date("2026-07-01T12:00:00Z");
    const made = await createAlert(db, {
      siteId,
      alert: { id: "weather", message: "Garden closed", level: "warning", href: "/weather" },
      actorUserId: "user-1"
    });
    expect(made).toEqual({
      id: "weather",
      message: "Garden closed",
      level: "warning",
      href: "/weather"
    });
    expect((await activeSiteAlerts(db, siteId, now)).map((alert) => alert.id)).toEqual(["weather"]);

    const changed = await updateAlert(db, {
      siteId,
      id: "weather",
      changes: { message: "Garden reopens at noon", level: "info", href: "" }
    });
    expect(changed).toEqual({ id: "weather", message: "Garden reopens at noon", level: "info" });

    expect(await endAlert(db, { siteId, id: "weather", now })).toBe("ended");
    expect(await activeSiteAlerts(db, siteId, now)).toEqual([]);
    expect((await listSiteAlerts(db, siteId))[0]?.endsAt).toBe(now.toISOString());
    await expect(
      endAlert(db, { siteId, id: "weather", now: new Date("2026-07-02T00:00:00Z") })
    ).rejects.toThrow(/already ended/);
  });

  it("removes an alert that has not started instead of ending it", async () => {
    const db = await database();
    const { siteId } = await fixture(db, new MemoryBlobStore(), true);
    await createAlert(db, {
      siteId,
      alert: { id: "later", message: "Later", startsAt: "2026-08-01T00:00:00Z" }
    });
    expect(await endAlert(db, { siteId, id: "later", now: new Date("2026-07-01T00:00:00Z") })).toBe(
      "removed"
    );
    expect(await listSiteAlerts(db, siteId)).toEqual([]);
  });

  it("applies the validation the old plugin setting had, and refuses a repeated id", async () => {
    const db = await database();
    const { siteId } = await fixture(db, new MemoryBlobStore(), true);
    const bad = (alert: Record<string, string>) =>
      expect(createAlert(db, { siteId, alert: { message: "x", ...alert } })).rejects.toBeInstanceOf(
        AlertError
      );
    await bad({ message: "" });
    await bad({ level: "loud" });
    await bad({ href: "javascript:alert(1)" });
    await bad({ startsAt: "2026-07-02", endsAt: "2026-07-01" });
    await bad({ id: "bad id" });
    await createAlert(db, { siteId, alert: { id: "once", message: "x" } });
    await expect(createAlert(db, { siteId, alert: { id: "once", message: "y" } })).rejects.toThrow(
      /already exists/
    );
    await expect(
      updateAlert(db, {
        siteId,
        id: "once",
        changes: { startsAt: "2026-07-02", endsAt: "2026-07-01" }
      })
    ).rejects.toBeInstanceOf(AlertError);
    await expect(updateAlert(db, { siteId, id: "missing", changes: {} })).rejects.toThrow(
      /not found/
    );
    expect((await createAlert(db, { siteId, alert: { message: "No id given" } })).id).toMatch(
      /^alert-[0-9a-f]{8}$/
    );
  });

  it("keeps one site's alerts away from another's", async () => {
    const db = await database();
    const first = await fixture(db, new MemoryBlobStore(), true);
    const second = await fixture(db, new MemoryBlobStore(), true);
    await createAlert(db, { siteId: first.siteId, alert: { id: "same", message: "One" } });
    await createAlert(db, { siteId: second.siteId, alert: { id: "same", message: "Two" } });
    expect((await listSiteAlerts(db, first.siteId)).map((alert) => alert.message)).toEqual(["One"]);
    expect((await listSiteAlerts(db, second.siteId)).map((alert) => alert.message)).toEqual([
      "Two"
    ]);
  });
});

describe("the published alerts file", () => {
  it("is written to the live tree with its schema, and only the file that changed is rewritten", async () => {
    const db = await database();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const { siteId } = await fixture(db, store, true);
    await syncSiteLive(db, store, siteId);
    expect(JSON.parse((await live(store, siteId, "_content/alerts.json")) ?? "{}")).toEqual({
      version: 1,
      kind: "alerts",
      alerts: []
    });
    expect(
      JSON.parse((await live(store, siteId, "_content/schema/alerts.schema.json")) ?? "{}")
    ).toMatchObject({
      $id: "alerts.schema.json"
    });

    await createAlert(db, { siteId, alert: { id: "weather", message: "Garden closed" } });
    store.reset();
    const settled: string[][] = [];
    const changed = await publishAlerts(db, store, siteId, async (sync) => {
      settled.push(sync.changed);
    });
    expect(changed).toEqual(["_content/alerts.json"]);
    expect(settled).toEqual([["_content/alerts.json"]]);
    expect(store.puts).toEqual([`${livePrefix(siteId)}_content/alerts.json`]);
    const file = JSON.parse((await live(store, siteId, "_content/alerts.json")) ?? "{}") as {
      alerts: Array<{ id: string }>;
    };
    expect(file.alerts.map((alert) => alert.id)).toEqual(["weather"]);

    store.reset();
    expect(await publishAlerts(db, store, siteId)).toEqual([]);
    expect(store.puts).toEqual([]);
  });

  it("leaves an alert that has ended out of the file, and ends it with no publish", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const { siteId } = await fixture(db, store, true);
    await syncSiteLive(db, store, siteId);
    await createAlert(db, { siteId, alert: { id: "weather", message: "Garden closed" } });
    await publishAlerts(db, store, siteId);
    await endAlert(db, { siteId, id: "weather" });
    await publishAlerts(db, store, siteId);
    expect(JSON.parse((await live(store, siteId, "_content/alerts.json")) ?? "{}").alerts).toEqual(
      []
    );
  });

  it("writes nothing for a site that has not been published", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const { siteId } = await fixture(db, store, false);
    await createAlert(db, { siteId, alert: { id: "a", message: "x" } });
    expect(await writeAlertsFiles(db, store, siteId)).toEqual([]);
    expect(await store.list(livePrefix(siteId))).toEqual([]);
  });

  it("survives a publish, including the first sync that clears files the snapshot does not hold", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const { siteId } = await fixture(db, store, true);
    await createAlert(db, { siteId, alert: { id: "weather", message: "Garden closed" } });
    await store.put(`${livePrefix(siteId)}_content/alerts.json`, text.encode("stale"));
    const settled: string[][] = [];
    await syncSiteLive(db, store, siteId, async (sync) => {
      settled.push(sync.changed);
    });
    expect(
      JSON.parse((await live(store, siteId, "_content/alerts.json")) ?? "{}").alerts
    ).toHaveLength(1);
    expect(settled.flat()).toContain("_content/alerts.json");

    settled.length = 0;
    await syncSiteLive(db, store, siteId, async (sync) => {
      settled.push(sync.changed);
    });
    expect(settled.flat()).not.toContain("_content/alerts.json");
    expect(await live(store, siteId, "_flagstage/alerts.js")).toContain("flagstageAlerts");
  });
});
