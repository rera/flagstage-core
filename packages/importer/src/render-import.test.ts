import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, importRun, site, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import type { BlobStore, StoredObject } from "@flagstage/storage";

import { startRenderFixture } from "./browser-fixture";
import { publicFetch } from "./public-fetch";
import {
  runImport,
  type FidelityReport,
  type ImportStats,
  type PageFetch,
  type RenderMode
} from "./index";

const LOCAL = { FLAGSTAGE_ALLOW_PRIVATE_FETCH: "1" };
const TEXT = new TextDecoder();

async function chromiumAvailable(): Promise<boolean> {
  try {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch();
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

const available = await chromiumAvailable();
if (!available && process.env.CI) {
  throw new Error("Chromium is not installed. Run `npx playwright install chromium` first.");
}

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

async function migratedDatabase() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0005_importer_settings.sql",
    "0007_snapshot_bytes.sql",
    "0008_import_caps.sql",
    "0013_import_task_sizing.sql",
    "0018_import_host_interval.sql",
    "0014_import_run_task.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
  return { client, db: drizzle(client, { schema: fullSchema }) as unknown as Database };
}

async function importFixture(mode: RenderMode) {
  const fixture = await startRenderFixture();
  const { client, db } = await migratedDatabase();
  try {
    await db.insert(account).values({ id: "acct-r", name: "Render", slug: "render" });
    await db.insert(site).values({
      id: "site-r",
      accountId: "acct-r",
      name: "Render",
      slug: "render",
      sourceUrl: fixture.origin,
      status: "importing"
    });
    await db.insert(importRun).values({
      id: "run-r",
      siteId: "site-r",
      sourceUrl: fixture.origin,
      status: "queued"
    });
    const store = memoryStore();
    const stored = await runImport({
      db,
      store,
      siteId: "site-r",
      importRunId: "run-r",
      sourceUrl: fixture.origin,
      appOrigin: "http://app.example.com",
      source: "public",
      caps: { maxDepth: 3 },
      fetchPage: publicFetch({ env: LOCAL }),
      render: {
        mode,
        concurrency: 2,
        idleTimeoutMs: 5_000,
        noSandbox: Boolean(process.env.CI),
        guard: { env: LOCAL }
      }
    });
    const run = await db.select().from(importRun).where(eq(importRun.id, "run-r"));
    const texts = [...store.files.values()]
      .map((file) => TEXT.decode(file.body))
      .filter((text) => text.includes("<title>"));
    return { stored, run: run[0], texts, files: [...store.files.keys()] };
  } finally {
    await client.close();
    await fixture.close();
  }
}

describe.skipIf(!available)("import render mode", () => {
  it("imports client-rendered pages in browser mode", async () => {
    const result = await importFixture("browser");
    expect(result.run?.status).not.toBe("failed");
    expect(result.stored.snapshotId).toBeTruthy();
    expect(result.texts.some((text) => text.includes("Client rendered trails"))).toBe(true);
    expect(result.texts.some((text) => text.includes("Client rendered detail one"))).toBe(true);
    expect(result.texts.some((text) => text.includes("Client rendered detail two"))).toBe(true);
  }, 60_000);

  it("misses them in http mode, which is why browser mode is the default", async () => {
    const result = await importFixture("http");
    expect(result.run?.status).not.toBe("failed");
    expect(result.stored.snapshotId).toBeTruthy();
    expect(result.texts.length).toBeGreaterThan(0);
    expect(result.texts.some((text) => text.includes("Client rendered"))).toBe(false);
  }, 60_000);

  it("fails the import with a way out when Chromium cannot start", async () => {
    const fixture = await startRenderFixture();
    const { client, db } = await migratedDatabase();
    try {
      await db.insert(account).values({ id: "acct-x", name: "Render", slug: "render" });
      await db.insert(site).values({
        id: "site-x",
        accountId: "acct-x",
        name: "Render",
        slug: "render",
        sourceUrl: fixture.origin,
        status: "importing"
      });
      await db.insert(importRun).values({
        id: "run-x",
        siteId: "site-x",
        sourceUrl: fixture.origin,
        status: "queued"
      });
      const result = await runImport({
        db,
        store: memoryStore(),
        siteId: "site-x",
        importRunId: "run-x",
        sourceUrl: fixture.origin,
        appOrigin: "http://app.example.com",
        source: "public",
        caps: { maxDepth: 3 },
        fetchPage: publicFetch({ env: LOCAL }),
        render: { mode: "browser", guard: { env: LOCAL }, executablePath: "/nonexistent/chromium" }
      });
      expect(result).toEqual({});
      const run = await db.select().from(importRun).where(eq(importRun.id, "run-x"));
      expect(run[0]?.status).toBe("failed");
      expect(run[0]?.error).toMatch(/IMPORT_RENDER=http/);
    } finally {
      await client.close();
      await fixture.close();
    }
  }, 60_000);
});

describe("import render report", () => {
  it("stores which pages fell back to unrendered and which asked for live data", async () => {
    const fixture = await startRenderFixture();
    const { client, db } = await migratedDatabase();
    try {
      await db.insert(account).values({ id: "acct-f", name: "Render", slug: "render" });
      await db.insert(site).values({
        id: "site-f",
        accountId: "acct-f",
        name: "Render",
        slug: "render",
        sourceUrl: fixture.origin,
        status: "importing"
      });
      await db.insert(importRun).values({
        id: "run-f",
        siteId: "site-f",
        sourceUrl: fixture.origin,
        status: "queued"
      });
      const read = publicFetch({ env: LOCAL });
      const renderPage: PageFetch = async (url) => {
        const page = await read(url);
        if (!page) return null;
        const path = new URL(url).pathname;
        if (path === "/p/one") {
          return { ...page, rendering: { rendered: false, reason: "Render failed." } };
        }
        return {
          ...page,
          rendering: {
            rendered: true,
            requests: path === "/" ? [{ method: "GET", path: "/api/items", via: "fetch" }] : []
          }
        };
      };
      const stored = await runImport({
        db,
        store: memoryStore(),
        siteId: "site-f",
        importRunId: "run-f",
        sourceUrl: fixture.origin,
        appOrigin: "http://app.example.com",
        source: "public",
        caps: { maxDepth: 3 },
        urls: [fixture.origin, `${fixture.origin}/p/one`, `${fixture.origin}/p/two`],
        fetchPage: read,
        renderPage
      });
      expect(stored.snapshotId).toBeTruthy();
      const run = (await db.select().from(importRun).where(eq(importRun.id, "run-f")))[0];
      const stats = run?.stats as ImportStats;
      expect(stats.render).toEqual({
        rendered: 2,
        unrendered: 1,
        unrenderedPages: [{ path: "/p/one", reason: "Render failed." }],
        pagesWithRuntimeRequests: 1,
        runtimeRequests: [
          { method: "GET", path: "/api/items", via: "fetch", pages: 1, samplePages: ["/"] }
        ]
      });
      const report = run?.fidelityReport as FidelityReport;
      expect(report.unrendered?.total).toBe(1);
      expect(report.unrendered?.pages.map((item) => item.page)).toEqual(["/p/one"]);
    } finally {
      await client.close();
      await fixture.close();
    }
  }, 60_000);
});
