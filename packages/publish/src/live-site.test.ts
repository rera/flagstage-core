import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, site, snapshot, type Database } from "@flagstage/db";
import * as schema from "@flagstage/db";
import {
  MemoryBlobStore,
  commitSourceTree,
  livePrefix,
  type BlobStore,
  type StoredObject
} from "@flagstage/storage";

import { readLiveState, syncSiteLive } from "./live";
import { materializeOutput } from "./materialize";
import { swapLive } from "./publish";

const TAG = '<script src="/_flagstage/alerts.js" defer></script>\n';

const text = new TextEncoder();
const decode = new TextDecoder();

async function database(): Promise<Database> {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0002_email_password.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0012_site_alerts.sql",
    "0006_edit_settings.sql"
  ]) {
    const sqlText = readFileSync(join(root, file), "utf8");
    for (const statement of sqlText.split("--> statement-breakpoint")) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
  return drizzle(client, { schema }) as unknown as Database;
}

/** Holds the first copy until released, so a sync can be caught part way. */
class GatedStore implements BlobStore {
  reached: Promise<void>;
  private arrive!: () => void;
  private open!: () => void;
  private opened: Promise<void>;
  private armed = true;

  constructor(private readonly inner: BlobStore) {
    this.reached = new Promise((resolve) => (this.arrive = resolve));
    this.opened = new Promise((resolve) => (this.open = resolve));
  }

  release() {
    this.open();
  }

  put(key: string, body: Uint8Array, contentType?: string) {
    return this.inner.put(key, body, contentType);
  }
  get(key: string): Promise<StoredObject | null> {
    return this.inner.get(key);
  }
  list(prefix: string) {
    return this.inner.list(prefix);
  }
  delete(key: string) {
    return this.inner.delete(key);
  }
  async copy(fromKey: string, toKey: string, options?: { contentType?: string }) {
    if (this.armed) {
      this.armed = false;
      this.arrive();
      await this.opened;
    }
    return this.inner.copy(fromKey, toKey, options);
  }
}

async function fixture(db: Database, store: BlobStore) {
  const accountId = randomUUID();
  const siteId = randomUUID();
  await db.insert(account).values({ id: accountId, name: "Team", slug: "team" });
  await db.insert(site).values({ id: siteId, accountId, name: "Docs", slug: "docs" });
  const ids: string[] = [];
  for (const home of ["<p>Zero</p>", "<p>One</p>", "<p>Two</p>"]) {
    const id = randomUUID();
    const storagePrefix = `snapshots/${siteId}/${id}/`;
    await commitSourceTree(store, {
      siteId,
      storagePrefix,
      parent: null,
      files: new Map([
        ["index.html", text.encode(home)],
        ["about.html", text.encode(`${home} about`)]
      ])
    });
    await materializeOutput({ store, siteId, storagePrefix });
    await db.insert(snapshot).values({ id, siteId, kind: "edit", storagePrefix });
    ids.push(id);
  }
  return { siteId, ids };
}

async function liveHome(store: BlobStore, siteId: string): Promise<string | null> {
  const object = await store.get(`${livePrefix(siteId)}index.html`);
  return object ? decode.decode(object.body) : null;
}

describe("live tree for a site", () => {
  it("ends on the snapshot the site points at when a publish and a rollback overlap", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const { siteId, ids } = await fixture(db, store);
    const [zero, one, two] = ids as [string, string, string];
    await db.update(site).set({ currentSnapshotId: zero }).where(eq(site.id, siteId));
    await syncSiteLive(db, store, siteId);

    expect(await swapLive(db, siteId, zero, one)).toBe(true);
    const gated = new GatedStore(store);
    const publish = syncSiteLive(db, gated, siteId);
    await gated.reached;
    const rollback = (async () => {
      expect(await swapLive(db, siteId, one, two)).toBe(true);
      return syncSiteLive(db, store, siteId);
    })();
    await new Promise((resolve) => setTimeout(resolve, 20));
    gated.release();
    await Promise.all([publish, rollback]);

    const rows = await db.select().from(site).where(eq(site.id, siteId));
    expect(rows[0]?.currentSnapshotId).toBe(two);
    expect(await liveHome(store, siteId)).toBe(`<p>Two</p>\n${TAG}`);
    expect((await readLiveState(store, siteId))?.snapshotPrefix).toBe(
      `snapshots/${siteId}/${two}/`
    );
  });

  it("syncs the current pointer, not the snapshot a late caller swapped to", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const { siteId, ids } = await fixture(db, store);
    const [zero, one, two] = ids as [string, string, string];
    await db.update(site).set({ currentSnapshotId: zero }).where(eq(site.id, siteId));
    await syncSiteLive(db, store, siteId);
    expect(await swapLive(db, siteId, zero, one)).toBe(true);
    expect(await swapLive(db, siteId, one, two)).toBe(true);
    await syncSiteLive(db, store, siteId);
    const late = await syncSiteLive(db, store, siteId);
    expect(late.changed).toEqual([]);
    expect(await liveHome(store, siteId)).toBe(`<p>Two</p>\n${TAG}`);
  });
});
