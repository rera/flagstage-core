import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { account, importRun, site, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import { PLUGINS_PATH } from "@flagstage/plugins";
import {
  MemoryBlobStore,
  readOutputFile,
  readOutputManifest,
  snapshotPrefix
} from "@flagstage/storage";

import { approveImport, storeImport } from "./index";
import type { CapturedFile, ImportResult } from "./types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function applyMigrations(client: PGlite) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0014_import_run_task.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0012_site_alerts.sql",
    "0005_importer_settings.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
}

let serviceUp = true;

function mockNetwork() {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubEnv("FLAGSTAGE_OEMBED_API_BASE", "");
  vi.stubEnv("FLAGSTAGE_ALLOW_PRIVATE_FETCH", "1");
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!serviceUp || !url.includes("youtube.com/oembed")) {
      return new Response("unavailable", { status: 503 });
    }
    const id = /v%3D([\w-]+)/.exec(url)?.[1] ?? "x";
    return new Response(
      JSON.stringify({
        type: "video",
        title: `Video ${id}`,
        provider_name: "YouTube",
        width: 480,
        height: 270,
        html: `<iframe src="https://www.youtube.com/embed/${id}"></iframe>`
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function pageFile(path: string, body: string): CapturedFile {
  return {
    path,
    body: encoder.encode(
      `<!doctype html><html><head><title>${path}</title></head><body><main>${body}</main></body></html>`
    ),
    contentType: "text/html; charset=utf-8"
  };
}

function imported(pages: CapturedFile[]): ImportResult {
  return {
    pages: [
      {
        path: PLUGINS_PATH,
        body: encoder.encode(
          JSON.stringify({ version: 1, plugins: { embeds: { enabled: true } } })
        ),
        contentType: "application/json"
      },
      ...pages
    ],
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
}

async function importThenGoLive(pages: CapturedFile[], beforeGoLive: () => void) {
  const client = new PGlite();
  await applyMigrations(client);
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  await db.insert(account).values({ id: "acct-1", name: "Parks", slug: "parks" });
  await db.insert(site).values({
    id: "site-1",
    accountId: "acct-1",
    name: "Parks",
    slug: "parks",
    sourceUrl: "https://example.test",
    status: "importing"
  });
  await db.insert(importRun).values({
    id: "run-1",
    siteId: "site-1",
    sourceUrl: "https://example.test",
    status: "running"
  });
  const store = new MemoryBlobStore();
  const stored = await storeImport({
    db,
    store,
    siteId: "site-1",
    importRunId: "run-1",
    result: imported(pages)
  });
  const prefix = snapshotPrefix("site-1", stored.snapshotId);
  const html = async (path: string) => {
    const manifest = await readOutputManifest(store, prefix);
    if (!manifest) throw new Error("No output manifest.");
    const object = await readOutputFile(store, prefix, manifest, path);
    return decoder.decode(object?.body);
  };
  const before = await Promise.all(pages.map((file) => html(file.path)));
  beforeGoLive();
  const published = await approveImport({
    db,
    store,
    siteId: "site-1",
    snapshotId: stored.snapshotId,
    host: "parks.localhost",
    hostMapPath: join(mkdtempSync(join(tmpdir(), "go-live-embeds-")), "hostmap.json")
  });
  expect(published.ok).toBe(true);
  const after = await Promise.all(pages.map((file) => html(file.path)));
  await client.close();
  return { before, after };
}

const count = (pages: string[], marker: string) =>
  pages.filter((html) => html.includes(marker)).length;

describe("the first go live after an import", () => {
  it("finishes the embeds an import build left as links because of the lookup limit", async () => {
    mockNetwork();
    serviceUp = true;
    const pages = Array.from({ length: 250 }, (_, index) =>
      pageFile(
        `video-${index}/index.html`,
        `<!--#embed url="https://www.youtube.com/watch?v=clip${String(index).padStart(3, "0")}" -->`
      )
    );
    const { before, after } = await importThenGoLive(pages, () => undefined);
    expect(count(before, 'data-embed="facade"')).toBe(200);
    expect(count(before, 'data-embed="link"')).toBe(50);
    expect(count(after, 'data-embed="facade"')).toBe(250);
    expect(count(after, 'data-embed="link"')).toBe(0);
  }, 120_000);

  it("resolves an embed whose service was down during the import", async () => {
    mockNetwork();
    serviceUp = false;
    const pages = [
      pageFile("index.html", '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" -->')
    ];
    const { before, after } = await importThenGoLive(pages, () => {
      serviceUp = true;
    });
    expect(before[0]).toContain('data-embed="link"');
    expect(after[0]).toContain('data-embed="facade"');
  });
});
