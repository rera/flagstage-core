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
import "@flagstage/plugins";
import { MemoryBlobStore, commitSourceTree, livePrefix } from "@flagstage/storage";

import { syncSiteLive } from "./live";
import { materializeOutput } from "./materialize";

const text = new TextEncoder();

async function database(): Promise<Database> {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0002_email_password.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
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

function post(n: number): string {
  const at = new Date(Date.UTC(2026, 5, 1, 12, 0, n)).toISOString();
  const ld = JSON.stringify({ "@type": "BlogPosting", headline: `Update ${n}`, datePublished: at });
  return `<!doctype html><html><head><title>Update ${n}</title><script type="application/ld+json">${ld}</script></head><body><article><h1>Update ${n}</h1><p>Body ${n}</p></article></body></html>`;
}

describe("publishing posts to a live collection", () => {
  it("writes the post, the feed head, and at most one new segment to the live site each time", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const accountId = randomUUID();
    const siteId = randomUUID();
    await db.insert(account).values({ id: accountId, name: "Team", slug: "team" });
    await db.insert(site).values({ id: siteId, accountId, name: "Blog", slug: "blog" });

    const base = new Map<string, Uint8Array>([
      ["index.html", text.encode("<html><head><title>Home</title></head><body>Home</body></html>")],
      [
        "live/final/index.html",
        text.encode(
          '<html><head><title>Live</title></head><body><section data-flagstage-live="final"></section></body></html>'
        )
      ],
      [
        ".flagstage/plugins.json",
        text.encode(
          JSON.stringify({
            version: 1,
            plugins: {
              live: { enabled: true, settings: { collections: [{ id: "final", pageSize: 4 }] } }
            }
          })
        )
      ]
    ]);

    let previousPrefix: string | null = null;
    const written: string[][] = [];
    for (let n = 1; n <= 12; n += 1) {
      const id = randomUUID();
      const storagePrefix = `snapshots/${siteId}/${id}/`;
      const files = new Map(base);
      for (let k = 1; k <= n; k += 1) files.set(`live/final/p${k}.html`, text.encode(post(k)));
      await commitSourceTree(store, { siteId, storagePrefix, parent: null, files });
      await materializeOutput({
        store,
        siteId,
        storagePrefix,
        previousStoragePrefix: previousPrefix
      });
      await db.insert(snapshot).values({ id, siteId, kind: "edit", storagePrefix });
      await db.update(site).set({ currentSnapshotId: id }).where(eq(site.id, siteId));
      const synced = await syncSiteLive(db, store, siteId);
      if (n > 1) written.push(synced.changed.filter((key) => key.startsWith("live/final/")));
      previousPrefix = storagePrefix;
    }

    for (const [index, keys] of written.entries()) {
      const n = index + 2;
      expect(keys).toContain(`live/final/p${n}.html`);
      expect(keys).toContain("live/final/posts.json");
      expect(keys.filter((key) => key.includes("/posts/")).length).toBeLessThanOrEqual(1);
      expect(keys.length).toBeLessThanOrEqual(3);
    }

    const head = await store.get(`${livePrefix(siteId)}live/final/posts.json`);
    const feed = JSON.parse(new TextDecoder().decode(head?.body)) as {
      total: number;
      posts: Array<{ title: string }>;
      older: string | null;
    };
    expect(feed.total).toBe(12);
    expect(feed.posts.map((item) => item.title)).toEqual([
      "Update 12",
      "Update 11",
      "Update 10",
      "Update 9"
    ]);
    expect(feed.older).toBe("/live/final/posts/2.json");
  });
});
