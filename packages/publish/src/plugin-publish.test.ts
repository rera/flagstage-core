import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pluginSecretsKey, setPluginSecret } from "@flagstage/core";
import { account, site, snapshot, type Database } from "@flagstage/db";
import * as schema from "@flagstage/db";
import { MemoryBlobStore, commitSourceTree, pluginStateKey } from "@flagstage/storage";

import { syncSiteLive } from "./live";
import { materializeOutput } from "./materialize";
import { readPluginPublishStatus } from "./plugin-publish";
import { swapLive } from "./publish";

const text = new TextEncoder();
const ADMIN = "admin-key-for-the-test-0001";
const SECRET = "b".repeat(40);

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
    "0006_edit_settings.sql",
    "0011_plugin_secret.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) await client.exec(statement.trim());
    }
  }
  return drizzle(client, { schema }) as unknown as Database;
}

const page = (title: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body><main><p>${title} text</p></main></body></html>`;

const plugins = (settings: Record<string, unknown>) =>
  JSON.stringify({ version: 1, plugins: { search: { enabled: true, settings } } });

type Call = { url: string; key: string | null; actions: string[] };

describe("plugin publish hooks run when a snapshot goes live", () => {
  const calls: Call[] = [];

  beforeEach(() => {
    calls.length = 0;
    vi.stubEnv("DATABASE_URL", "postgres://unused");
    vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
    vi.stubEnv("APP_URL", "http://127.0.0.1:3000");
    vi.stubEnv("FLAGSTAGE_ALGOLIA_ENDPOINTS", "http://127.0.0.1:4010");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        requests: Array<{ action: string; body: { objectID: string } }>;
      };
      calls.push({
        url,
        key: (init.headers as Record<string, string>)["x-algolia-api-key"] ?? null,
        actions: body.requests.map((item) => `${item.action}:${item.body.objectID}`)
      });
      return new Response("{}");
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function snapshotOf(
    db: Database,
    store: MemoryBlobStore,
    siteId: string,
    files: Record<string, string>
  ) {
    const id = randomUUID();
    const storagePrefix = `snapshots/${siteId}/${id}/`;
    await commitSourceTree(store, {
      siteId,
      storagePrefix,
      parent: null,
      files: new Map(Object.entries(files).map(([path, body]) => [path, text.encode(body)]))
    });
    await materializeOutput({ store, siteId, storagePrefix });
    await db.insert(snapshot).values({ id, siteId, kind: "edit", storagePrefix });
    return id;
  }

  it("pushes records with the site's admin key, then only the difference, and records the outcome", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const accountId = randomUUID();
    const siteId = randomUUID();
    await db.insert(account).values({ id: accountId, name: "Team", slug: "team" });
    await db.insert(site).values({ id: siteId, accountId, name: "Docs", slug: "docs" });
    await setPluginSecret(db, pluginSecretsKey({ BETTER_AUTH_SECRET: SECRET }), {
      siteId,
      pluginId: "search",
      name: "admin_key",
      value: ADMIN
    });
    const config = plugins({
      provider: "algolia",
      algoliaAppId: "APP12345",
      algoliaIndex: "pages",
      algoliaSearchKey: "searchonlykey1234",
      algoliaEndpoint: "http://127.0.0.1:4010"
    });
    const one = await snapshotOf(db, store, siteId, {
      "index.html": page("Home"),
      "news.html": page("News"),
      ".flagstage/plugins.json": config
    });
    const two = await snapshotOf(db, store, siteId, {
      "index.html": page("Home"),
      ".flagstage/plugins.json": config
    });

    await db.update(site).set({ currentSnapshotId: one }).where(eq(site.id, siteId));
    await syncSiteLive(db, store, siteId);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      url: "http://127.0.0.1:4010/1/indexes/pages/batch",
      key: ADMIN,
      actions: ["updateObject:/", "updateObject:/news.html"]
    });
    const first = await readPluginPublishStatus(store, siteId, "search");
    expect(first).toMatchObject({ ok: true });
    expect(first?.summary).toMatch(/Added or updated 2 records/);

    await syncSiteLive(db, store, siteId);
    expect(calls).toHaveLength(1);

    expect(await swapLive(db, siteId, one, two)).toBe(true);
    await syncSiteLive(db, store, siteId);
    expect(calls[1]?.actions).toEqual(["deleteObject:/news.html"]);

    const stored = await store.get(pluginStateKey(siteId, "search"));
    expect(new TextDecoder().decode(stored?.body)).not.toContain(ADMIN);
  });

  it("does not undo the publish when the provider fails, and shows what went wrong", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const accountId = randomUUID();
    const siteId = randomUUID();
    await db.insert(account).values({ id: accountId, name: "Team", slug: "team" });
    await db.insert(site).values({ id: siteId, accountId, name: "Docs", slug: "docs" });
    await setPluginSecret(db, pluginSecretsKey({ BETTER_AUTH_SECRET: SECRET }), {
      siteId,
      pluginId: "search",
      name: "admin_key",
      value: ADMIN
    });
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ message: "Bad key" }), { status: 403 })
    );
    const id = await snapshotOf(db, store, siteId, {
      "index.html": page("Home"),
      ".flagstage/plugins.json": plugins({
        provider: "algolia",
        algoliaAppId: "APP12345",
        algoliaIndex: "pages",
        algoliaEndpoint: "http://127.0.0.1:4010"
      })
    });
    await db.update(site).set({ currentSnapshotId: id }).where(eq(site.id, siteId));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const synced = await syncSiteLive(db, store, siteId);

    expect(synced.changed).toContain("index.html");
    const status = await readPluginPublishStatus(store, siteId, "search");
    expect(status?.ok).toBe(false);
    expect(status?.summary).toContain("Algolia answered 403. Bad key");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ADMIN);
    warn.mockRestore();
  });

  it("does nothing for a site whose plugins have no publish hook", async () => {
    const db = await database();
    const store = new MemoryBlobStore();
    const accountId = randomUUID();
    const siteId = randomUUID();
    await db.insert(account).values({ id: accountId, name: "Team", slug: "team" });
    await db.insert(site).values({ id: siteId, accountId, name: "Docs", slug: "docs" });
    const id = await snapshotOf(db, store, siteId, { "index.html": page("Home") });
    await db.update(site).set({ currentSnapshotId: id }).where(eq(site.id, siteId));
    await syncSiteLive(db, store, siteId);
    expect(calls).toEqual([]);
    expect(await readPluginPublishStatus(store, siteId, "search")).toBeNull();
  });
});
