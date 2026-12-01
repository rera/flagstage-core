import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, describe, expect, it } from "vitest";

import { account, importRun, site, siteRedirect, snapshot, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import {
  openSource,
  readOutputManifest,
  type BlobStore,
  type StoredObject
} from "@flagstage/storage";

import {
  contentfulImporter,
  createContentfulImporter,
  registerImporter,
  runImport,
  sealSecret
} from "./index";
import { FIXTURE_SITE, FIXTURE_SPACE } from "./contentful/fixtures";
import { harness } from "./contentful/fixtures/harness";
import type { Entry } from "./contentful/types";

const SERVER_SECRET = "a-server-secret-of-at-least-32-characters";

function memoryStore(): BlobStore & { files: Map<string, StoredObject> } {
  const files = new Map<string, StoredObject>();
  return {
    files,
    async put(key, body, contentType) {
      files.set(key, { body, contentType: contentType ?? "application/octet-stream" });
    },
    async get(key) {
      return files.get(key) ?? null;
    },
    async list(prefix) {
      return [...files.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, size: files.get(key)?.body.byteLength ?? 0 }));
    },
    async delete(key) {
      files.delete(key);
    },
    async copy(from, to) {
      const object = files.get(from);
      if (!object) throw new Error(`Missing ${from}`);
      files.set(to, { body: new Uint8Array(object.body), contentType: object.contentType });
    }
  };
}

async function database(): Promise<{ client: PGlite; db: Database }> {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0014_import_run_task.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0005_importer_settings.sql",
    "0007_snapshot_bytes.sql",
    "0008_import_caps.sql",
    "0013_import_task_sizing.sql",
    "0018_import_host_interval.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  await db.insert(account).values({ id: "acct", name: "Acme", slug: "acme" });
  await db.insert(site).values({
    id: "site-cf",
    accountId: "acct",
    name: "Acme",
    slug: "acme",
    sourceUrl: FIXTURE_SITE,
    status: "importing"
  });
  return { client, db };
}

const config = (extra: Record<string, unknown> = {}) => ({
  spaceId: FIXTURE_SPACE,
  contentTypes: {
    story: { urlPattern: "/story/{slug}" },
    page: { urlPattern: "/acme/{slug}" }
  },
  ...extra
});

async function queue(db: Database, id: string, token: string, extra: Record<string, unknown> = {}) {
  await db.insert(importRun).values({
    id,
    siteId: "site-cf",
    sourceUrl: FIXTURE_SITE,
    status: "queued",
    options: {
      source: "contentful",
      config: config(extra),
      secrets: { accessToken: sealSecret(token, SERVER_SECRET) }
    }
  });
}

afterAll(() => {
  registerImporter(contentfulImporter);
});

describe("Contentful import through runImport", () => {
  it("reads settings and the sealed token from the row, then removes the token", async () => {
    const { mock, site: publicSite, sleeps } = harness({ space: { stories: 6 } });
    registerImporter(
      createContentfulImporter({
        fetch: mock.fetch,
        hostIntervalMs: 0,
        sleep: async (ms) => void sleeps.push(ms)
      })
    );
    const { client, db } = await database();
    const store = memoryStore();
    await queue(db, "run-1", mock.token);
    const stored = await runImport({
      db,
      store,
      siteId: "site-cf",
      importRunId: "run-1",
      sourceUrl: FIXTURE_SITE,
      appOrigin: "https://app.test",
      caps: { maxDepth: 1 },
      secretKey: SERVER_SECRET,
      fetchPage: publicSite.fetchPage
    });
    expect(stored.snapshotId).toBeTruthy();
    const prefix = `snapshots/site-cf/${stored.snapshotId}/`;
    const source = await openSource(store, prefix);
    const story = new TextDecoder().decode(
      (await source.get("story/maple-grove-holds-off-the-field-at-lakeside-1/index.html"))?.body
    );
    expect(story).toContain("Maple Grove holds off the field at Lakeside");
    expect(source.refs.has("_templates/cf-story.html")).toBe(true);
    expect(source.refs.has(".flagstage/contentful/state.json")).toBe(true);
    expect(source.refs.has("assets/contentful/asset001/hero-1.jpg")).toBe(true);
    expect(source.refs.has(".flagstage/plugins.json")).toBe(true);
    const discovery = JSON.parse(
      new TextDecoder().decode((await source.get(".flagstage/discovery.json"))?.body)
    );
    expect(discovery.importer).toBe("contentful");
    expect(discovery.pages.scanned).toBeGreaterThan(0);
    const built = (await readOutputManifest(store, prefix))?.files ?? {};
    expect(
      Object.hasOwn(built, "story/maple-grove-holds-off-the-field-at-lakeside-1/index.html")
    ).toBe(true);
    expect(Object.hasOwn(built, "_templates/cf-story.html")).toBe(false);
    expect([...store.files.keys()].filter((key) => key.startsWith("imports/"))).toEqual([]);

    const row = (await db.select().from(importRun).where(eq(importRun.id, "run-1")))[0];
    expect(row?.status).toBe("preview");
    expect(row?.options).toMatchObject({ source: "contentful" });
    expect(JSON.stringify(row)).not.toContain(mock.token);
    expect(JSON.stringify(row?.options)).not.toContain("secrets");
    expect(JSON.stringify(row?.options)).not.toContain("accessToken");
    for (const [key, object] of store.files) {
      expect(new TextDecoder().decode(object.body), key).not.toContain(mock.token);
    }
    await client.close();
  });

  it("re-imports into the same site: same pages, a delta read, a redirect for a changed slug", async () => {
    const { mock, site: publicSite } = harness({ space: { stories: 5 } });
    registerImporter(
      createContentfulImporter({
        fetch: mock.fetch,
        hostIntervalMs: 0,
        sleep: async () => undefined
      })
    );
    const { client, db } = await database();
    const store = memoryStore();
    const input = (runId: string) => ({
      db,
      store,
      siteId: "site-cf",
      importRunId: runId,
      sourceUrl: FIXTURE_SITE,
      appOrigin: "https://app.test",
      caps: { maxDepth: 1 },
      secretKey: SERVER_SECRET,
      fetchPage: publicSite.fetchPage
    });
    await queue(db, "run-a", mock.token);
    const first = await runImport(input("run-a"));
    const storyPaths = async (snapshotId: string | undefined) =>
      [...(await openSource(store, `snapshots/site-cf/${snapshotId}/`)).refs.keys()].filter(
        (path) => path.startsWith("story/")
      );
    const firstFiles = await storyPaths(first.snapshotId);
    expect(firstFiles).toHaveLength(5);

    const renamed = structuredClone(mock.entries.get("story0002")) as Entry;
    renamed.fields.slug = { "en-US": "renamed-story" };
    mock.upsertEntry(renamed);
    const before = mock.requests.length;
    await queue(db, "run-b", mock.token);
    const second = await runImport(input("run-b"));
    expect(second.snapshotId).toBeTruthy();
    expect(second.snapshotId).not.toBe(first.snapshotId);
    const secondFiles = await storyPaths(second.snapshotId);
    expect(secondFiles).toHaveLength(5);
    expect(secondFiles).toContain("story/renamed-story/index.html");
    expect(mock.requests.slice(before).some((request) => request.url.includes("sync_token="))).toBe(
      true
    );
    expect(
      mock.requests.slice(before).some((request) => request.url.includes("initial=true"))
    ).toBe(false);

    const redirects = await db.select().from(siteRedirect);
    expect(redirects).toEqual([
      expect.objectContaining({
        fromPath: "/story/inside-the-acme-open-setup-2",
        toPath: "/story/renamed-story",
        source: "contentful"
      })
    ]);
    expect((await db.select().from(snapshot)).length).toBe(2);
    await client.close();
  });

  it("keeps redirects in step when a slug is reverted or an old path is reused", async () => {
    const { mock, site: publicSite } = harness({ space: { stories: 5 } });
    registerImporter(
      createContentfulImporter({
        fetch: mock.fetch,
        hostIntervalMs: 0,
        sleep: async () => undefined
      })
    );
    const { client, db } = await database();
    const store = memoryStore();
    const input = (runId: string) => ({
      db,
      store,
      siteId: "site-cf",
      importRunId: runId,
      sourceUrl: FIXTURE_SITE,
      appOrigin: "https://app.test",
      caps: { maxDepth: 1 },
      secretKey: SERVER_SECRET,
      fetchPage: publicSite.fetchPage
    });
    const reslug = (id: string, slug: string) => {
      const entry = structuredClone(mock.entries.get(id)) as Entry;
      entry.fields.slug = { "en-US": slug };
      mock.upsertEntry(entry);
    };
    const redirects = async () =>
      (await db.select().from(siteRedirect))
        .map((row) => `${row.fromPath} -> ${row.toPath}`)
        .sort();

    await queue(db, "run-1", mock.token);
    await runImport(input("run-1"));
    const original = "inside-the-acme-open-setup-2";

    reslug("story0002", "renamed-story");
    await queue(db, "run-2", mock.token);
    await runImport(input("run-2"));
    expect(await redirects()).toEqual([`/story/${original} -> /story/renamed-story`]);

    reslug("story0002", original);
    await queue(db, "run-3", mock.token);
    await runImport(input("run-3"));
    expect(await redirects()).toEqual([`/story/renamed-story -> /story/${original}`]);

    reslug("story0002", "renamed-again");
    reslug("story0003", "renamed-story");
    await queue(db, "run-4", mock.token);
    await runImport(input("run-4"));
    const last = await redirects();
    expect(last).toHaveLength(2);
    expect(last).toContain(`/story/${original} -> /story/renamed-again`);
    expect(last.some((line) => line.startsWith("/story/renamed-story "))).toBe(false);
    expect(last.some((line) => line.endsWith(" -> /story/renamed-story"))).toBe(true);
    await client.close();
  });

  it("removes the sealed token from the row before the importer makes its first request", async () => {
    const { mock, site: publicSite } = harness({ space: { stories: 2 } });
    const { client, db } = await database();
    const rowsSeen: string[] = [];
    registerImporter(
      createContentfulImporter({
        fetch: async (url, init) => {
          const row = (await db.select().from(importRun).where(eq(importRun.id, "run-early")))[0];
          rowsSeen.push(JSON.stringify(row?.options));
          return mock.fetch(url, init);
        },
        hostIntervalMs: 0,
        sleep: async () => undefined
      })
    );
    await queue(db, "run-early", mock.token);
    await runImport({
      db,
      store: memoryStore(),
      siteId: "site-cf",
      importRunId: "run-early",
      sourceUrl: FIXTURE_SITE,
      appOrigin: "https://app.test",
      caps: { maxDepth: 1 },
      secretKey: SERVER_SECRET,
      fetchPage: publicSite.fetchPage
    });
    expect(rowsSeen.length).toBeGreaterThan(0);
    expect(rowsSeen[0]).not.toContain("secrets");
    await client.close();
  });

  it("fails with a plain message, keeps the token out of the row, and removes it", async () => {
    const { mock, site: publicSite } = harness({ space: { stories: 2 } });
    registerImporter(
      createContentfulImporter({
        fetch: mock.fetch,
        hostIntervalMs: 0,
        sleep: async () => undefined
      })
    );
    const { client, db } = await database();
    await queue(db, "run-bad", "not-the-right-token-123");
    const result = await runImport({
      db,
      store: memoryStore(),
      siteId: "site-cf",
      importRunId: "run-bad",
      sourceUrl: FIXTURE_SITE,
      appOrigin: "https://app.test",
      caps: { maxDepth: 1 },
      secretKey: SERVER_SECRET,
      fetchPage: publicSite.fetchPage
    });
    expect(result).toEqual({});
    const row = (await db.select().from(importRun).where(eq(importRun.id, "run-bad")))[0];
    expect(row?.status).toBe("failed");
    expect(row?.error).toMatch(/did not accept the access token/);
    expect(JSON.stringify(row)).not.toContain("not-the-right-token-123");
    expect(JSON.stringify(row?.options)).not.toContain("secrets");
    await client.close();
  });

  it("fails when the sealed token cannot be opened with the server's key", async () => {
    const { client, db } = await database();
    await queue(db, "run-key", "some-token-value-12345");
    const result = await runImport({
      db,
      store: memoryStore(),
      siteId: "site-cf",
      importRunId: "run-key",
      sourceUrl: FIXTURE_SITE,
      appOrigin: "https://app.test",
      caps: { maxDepth: 1 },
      secretKey: "a-different-server-secret-that-is-long-enough"
    });
    expect(result).toEqual({});
    const row = (await db.select().from(importRun).where(eq(importRun.id, "run-key")))[0];
    expect(row?.error).toMatch(/could not be opened/);
    expect(JSON.stringify(row?.options)).not.toContain("secrets");
    await client.close();
  });
});
