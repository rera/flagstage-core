import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";

import { account, importRun, site, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import { syncLive, reviewStoredPublish } from "@flagstage/publish";
import {
  livePrefix,
  hashBytes,
  openPublicFile,
  MemoryBlobStore,
  snapshotPrefix,
  openSource
} from "@flagstage/storage";

import { registerImporter } from "./registry";
import { stageText } from "./capture";
import { storeImport } from "./persist";
import { runImport } from "./run";
import { RunSupersededError, trackRunProgress } from "./run-progress";
import type { Fetched, PageFetch } from "./types";

const ORIGIN = "https://retry.example";

async function database() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of readdirSync(root)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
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
    id: "site",
    accountId: "acct",
    name: "Retry",
    slug: "retry",
    sourceUrl: ORIGIN,
    status: "importing"
  });
  return { client, db };
}

async function addRun(db: Database, id: string, status: string, options: object = {}) {
  await db.insert(importRun).values({ id, siteId: "site", sourceUrl: ORIGIN, status, options });
}

function page(body: string): Fetched {
  return {
    status: 200,
    body: new TextEncoder().encode(body),
    contentType: "text/html; charset=utf-8"
  };
}

function siteOf(total: number, onPage?: (path: string) => void): PageFetch {
  return async (url) => {
    const path = new URL(url).pathname;
    if (path === "/robots.txt") {
      return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
    }
    if (path === "/sitemap.xml") {
      const locs = Array.from(
        { length: total },
        (_, index) => `<url><loc>${ORIGIN}/p/${index}</loc></url>`
      ).join("");
      return {
        status: 200,
        body: new TextEncoder().encode(`<urlset>${locs}</urlset>`),
        contentType: "application/xml"
      };
    }
    onPage?.(path);
    return page(`<!doctype html><title>${path}</title><p>${path}</p>`);
  };
}

function importInput(db: Database, store: MemoryBlobStore, runId: string, fetchPage: PageFetch) {
  return {
    db,
    store,
    siteId: "site",
    importRunId: runId,
    sourceUrl: ORIGIN,
    appOrigin: "https://app.example",
    caps: { maxPages: 100, maxDepth: 1, maxAssets: 10 },
    fetchPage
  };
}

function keysUnder(store: MemoryBlobStore, prefix: string) {
  return store.list(prefix).then((items) => items.map((item) => item.key));
}

describe("a retried import", () => {
  it("continues from the pages the failed run captured, then clears them", async () => {
    const { client, db } = await database();
    try {
      const store = new MemoryBlobStore();
      await addRun(db, "run-1", "queued");
      const failing = siteOf(6, (path) => {
        if (path === "/p/3") throw new Error("connection reset");
      });
      const first = await runImport(importInput(db, store, "run-1", failing));
      expect(first).toEqual({});
      const [failed] = await db.select().from(importRun).where(eq(importRun.id, "run-1"));
      expect(failed?.status).toBe("failed");
      expect(await keysUnder(store, "imports/run-1/")).not.toHaveLength(0);

      await addRun(db, "run-2", "queued", { captureRun: "run-1" });
      const fetched: string[] = [];
      const second = await runImport(
        importInput(
          db,
          store,
          "run-2",
          siteOf(6, (path) => fetched.push(path))
        )
      );

      expect(second.snapshotId).toBeTruthy();
      expect(fetched.filter((path) => path.startsWith("/p/")).sort()).toEqual([
        "/p/3",
        "/p/4",
        "/p/5"
      ]);
      expect(await keysUnder(store, "imports/")).toEqual([]);
      const [done] = await db.select().from(importRun).where(eq(importRun.id, "run-2"));
      expect(done?.status).toBe("preview");
      expect(done?.stats).toMatchObject({ pagesDone: 7, pagesFound: 7 });
    } finally {
      await client.close();
    }
  });

  it("removes what earlier failed runs left, other than the capture it continues", async () => {
    const { client, db } = await database();
    try {
      const store = new MemoryBlobStore();
      const bytes = new Uint8Array([1]);
      await addRun(db, "run-old", "failed");
      await addRun(db, "run-kept", "failed");
      await store.put("imports/run-old/files/index.html", bytes);
      await store.put("imports/run-old/progress/00000000.json", bytes);
      await store.put("imports/run-kept/files/other.html", bytes);
      await addRun(db, "run-next", "queued", { captureRun: "run-kept" });

      const outcome = await runImport(importInput(db, store, "run-next", siteOf(2)));

      expect(outcome.snapshotId).toBeTruthy();
      expect(await keysUnder(store, "imports/run-old/")).toEqual([]);
    } finally {
      await client.close();
    }
  });
});

describe("a replaced run", () => {
  it("does not start when it is no longer queued", async () => {
    const { client, db } = await database();
    try {
      const store = new MemoryBlobStore();
      await addRun(db, "run-replaced", "failed");
      const fetched: string[] = [];

      const outcome = await runImport(
        importInput(
          db,
          store,
          "run-replaced",
          siteOf(2, (path) => fetched.push(path))
        )
      );

      expect(outcome).toEqual({});
      expect(fetched).toEqual([]);
      const [row] = await db.select().from(importRun).where(eq(importRun.id, "run-replaced"));
      expect(row?.status).toBe("failed");
      const [owner] = await db.select().from(site).where(eq(site.id, "site"));
      expect(owner?.status).toBe("importing");
    } finally {
      await client.close();
    }
  });

  it("stops without touching the run or the site once it learns it was replaced", async () => {
    const { client, db } = await database();
    try {
      const store = new MemoryBlobStore();
      await addRun(db, "run-zombie", "queued");
      const fetched: string[] = [];
      let replaced = false;
      const fetchPage = siteOf(5, (path) => fetched.push(path));
      const outcome = await runImport(
        importInput(db, store, "run-zombie", async (url) => {
          if (!replaced) {
            replaced = true;
            await db
              .update(importRun)
              .set({ status: "failed", error: "replaced by a retry" })
              .where(eq(importRun.id, "run-zombie"));
          }
          return fetchPage(url);
        })
      );

      expect(outcome).toEqual({});
      expect(fetched.filter((path) => path.startsWith("/p/"))).toEqual([]);
      const [row] = await db.select().from(importRun).where(eq(importRun.id, "run-zombie"));
      expect(row).toMatchObject({ status: "failed", error: "replaced by a retry" });
      const [owner] = await db.select().from(site).where(eq(site.id, "site"));
      expect(owner?.status).toBe("importing");
      expect(await db.select().from(fullSchema.snapshot)).toHaveLength(0);
    } finally {
      await client.close();
    }
  });
});

describe("storing an import", () => {
  it("does not move the site to the snapshot of a run that is no longer running", async () => {
    const { client, db } = await database();
    try {
      await addRun(db, "run-late", "failed");
      const store = new MemoryBlobStore();
      const stats = { pages: 1, assets: 0 };
      const result = {
        pages: [
          {
            path: "index.html",
            body: new TextEncoder().encode("<p>hi</p>"),
            contentType: "text/html"
          }
        ],
        assets: [],
        redirects: [],
        forms: [],
        report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
        stats
      };

      await expect(
        storeImport({ db, store, siteId: "site", importRunId: "run-late", result })
      ).rejects.toBeInstanceOf(RunSupersededError);

      const [owner] = await db.select().from(site).where(eq(site.id, "site"));
      expect(owner).toMatchObject({ status: "importing", draftSnapshotId: null });
      const [row] = await db.select().from(importRun).where(eq(importRun.id, "run-late"));
      expect(row?.status).toBe("failed");
    } finally {
      await client.close();
    }
  });
});

describe("import progress writes", () => {
  it("sends a skip recorded while the previous write was in flight", async () => {
    const { client, db } = await database();
    try {
      await addRun(db, "run-late", "running");
      const progress = trackRunProgress({
        db,
        importRunId: "run-late",
        siteId: "site",
        intervalMs: 60_000
      });
      const skipped = [{ path: "/a", reason: "HTTP 404" }];
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      let added = false;
      vi.spyOn(client, "query").mockImplementation(((...args: unknown[]) => {
        if (!added && /update "import_run"/i.test(String(args[0]))) {
          added = true;
          skipped.push({ path: "/b", reason: "HTTP 404" });
        }
        return query(...args);
      }) as unknown as typeof client.query);

      await progress.report({ stage: "crawling", pagesFound: 3, pagesDone: 2, skipped });
      expect(added).toBe(true);
      await progress.report({ stage: "crawling", pagesFound: 3, pagesDone: 3, skipped });
      await progress.flush();
      await progress.stop();

      const [row] = await db.select().from(importRun).where(eq(importRun.id, "run-late"));
      expect(row?.stats).toMatchObject({
        skipped: [
          { path: "/a", reason: "HTTP 404" },
          { path: "/b", reason: "HTTP 404" }
        ]
      });
    } finally {
      await client.close();
    }
  });

  it("writes stats a handful of times for a crawl of many pages", async () => {
    const { client, db } = await database();
    try {
      const store = new MemoryBlobStore();
      await addRun(db, "run-many", "queued");
      const query = vi.spyOn(client, "query");

      const outcome = await runImport(importInput(db, store, "run-many", siteOf(20)));

      expect(outcome.snapshotId).toBeTruthy();
      const statWrites = query.mock.calls.filter(
        ([text]) => /update "import_run"/i.test(String(text)) && /"stats"/.test(String(text))
      );
      expect(statWrites.length).toBeGreaterThan(0);
      expect(statWrites.length).toBeLessThan(10);
    } finally {
      await client.close();
    }
  });

  it("keeps a heartbeat while nothing is reported, and learns when the run is taken away", async () => {
    const { client, db } = await database();
    try {
      await addRun(db, "run-beat", "running");
      const before = new Date(Date.now() - 60_000);
      await db.update(importRun).set({ updatedAt: before }).where(eq(importRun.id, "run-beat"));
      const progress = trackRunProgress({
        db,
        importRunId: "run-beat",
        siteId: "site",
        intervalMs: 10
      });
      await progress.report({ stage: "crawling", pagesFound: 3, pagesDone: 1, skipped: [] });
      await vi.waitFor(async () => {
        const [row] = await db.select().from(importRun).where(eq(importRun.id, "run-beat"));
        expect(row?.updatedAt.getTime()).toBeGreaterThan(before.getTime() + 30_000);
        expect(row?.stats).toMatchObject({ stage: "crawling", pagesFound: 3, pagesDone: 1 });
      });

      await db.update(importRun).set({ status: "failed" }).where(eq(importRun.id, "run-beat"));
      await expect(progress.confirm()).rejects.toBeInstanceOf(RunSupersededError);
      await expect(
        progress.report({ stage: "crawling", pagesFound: 3, pagesDone: 2, skipped: [] })
      ).rejects.toBeInstanceOf(RunSupersededError);
      await progress.stop();
    } finally {
      await client.close();
    }
  });

  it("sends the skipped list only when it changed", async () => {
    const { client, db } = await database();
    try {
      await addRun(db, "run-skips", "running");
      const progress = trackRunProgress({
        db,
        importRunId: "run-skips",
        siteId: "site",
        intervalMs: 60_000
      });
      const skipped = [{ path: "/gone", reason: "HTTP 404" }];
      await progress.report({ stage: "discovering", pagesFound: 0, pagesDone: 0, skipped: [] });
      await progress.report({ stage: "crawling", pagesFound: 2, pagesDone: 1, skipped });
      await progress.report({ stage: "rewriting", pagesFound: 2, pagesDone: 2, skipped });
      await progress.stop();

      const [row] = await db.select().from(importRun).where(eq(importRun.id, "run-skips"));
      expect(row?.stats).toEqual({
        stage: "rewriting",
        pagesFound: 2,
        pagesDone: 2,
        skipped
      });
    } finally {
      await client.close();
    }
  });
});

it("rewrites, inventories and publishes pages outside the analysis sample", async () => {
  const { client, db } = await database();
  try {
    const store = new MemoryBlobStore();
    await addRun(db, "large", "queued");
    const prefix = "imports/large/";
    registerImporter({
      id: "stored-pages",
      label: "Stored pages",
      detect: () => null,
      async run() {
        const file = await stageText(
          { store, prefix },
          {
            path: "late.html",
            ...page(
              '<html><body>Late page<img src="https://media.example.org/p.jpg"></body></html>'
            )
          }
        );
        return {
          capturePrefix: prefix,
          pages: [{ path: "index.html", ...page("<html><body>Home</body></html>") }, file],
          assets: [],
          forms: [],
          redirects: [],
          stats: { pages: 2, assets: 0 },
          report: { forms: [], plugins: [], uncertain: [], missingAssets: [], cssBackgrounds: [] }
        };
      }
    });
    const result = await runImport({
      ...importInput(db, store, "large", async () => ({
        status: 200,
        contentType: "image/jpeg",
        body: Buffer.from("image")
      })),
      source: "stored-pages"
    });
    if (!result.snapshotId) throw new Error("Missing import");
    const storagePrefix = snapshotPrefix("site", result.snapshotId);
    const source = await openSource(store, storagePrefix);
    const html = new TextDecoder().decode((await source.get("late.html"))?.body);
    expect(html).toContain("Late page");
    expect(html).toContain("/assets/hosted/");
    expect(
      [...source.refs.keys()].some((key) => key.startsWith(".flagstage/baseline-parts/"))
    ).toBe(true);
    expect((await reviewStoredPublish({ store, storagePrefix, mode: "import" })).blocked).toBe(
      false
    );
    expect(await store.list(prefix)).toEqual([]);
  } finally {
    await client.close();
  }
});

it("preserves extensionless downloads and rewrites media in streamed stylesheets", async () => {
  const { client, db } = await database();
  try {
    const store = new MemoryBlobStore();
    const pdf = Buffer.alloc(6 * 1024 ** 2, 255);
    pdf.write('%PDF-1.7\n<!--#include virtual="/_inc/missing" -->');
    const media = "https://media.example.org/background.png";
    const css = Buffer.from(" ".repeat(5 * 1024 ** 2 - 2) + "url(" + media + "#icon) /* ✓ */");
    const get = store.get.bind(store);
    vi.spyOn(store, "getStream").mockImplementation(async (key) => {
      const object = await get(key);
      if (!object) return null;
      const { body, contentType } = object;
      return {
        contentType,
        size: body.length,
        body: (async function* () {
          for (let i = 0; i < body.length; i += 65536) yield body.subarray(i, i + 65536);
        })()
      };
    });
    vi.spyOn(store, "get").mockImplementation(async (key) => {
      const object = await get(key);
      if (object && object.body.length >= 5 * 1024 ** 2) throw Error("Buffered " + key);
      return object;
    });
    const fetchPage: PageFetch = async (url, request) => {
      const path = new URL(url).pathname;
      if (path === "/")
        return page('<link rel="stylesheet" href="/site.css"><a href="/guide">Guide</a>');
      if (url === media)
        return { status: 200, body: Buffer.from("image"), contentType: "image/png" };
      if (path !== "/guide" && path !== "/site.css") return null;
      const contentType = path === "/guide" ? "application/pdf" : "text/css";
      const sink = request?.stream?.(contentType, 200);
      if (!sink) throw Error("Missing stream");
      await sink(
        (async function* () {
          yield path === "/guide" ? pdf : css;
        })()
      );
      return { status: 200, body: new Uint8Array(), contentType };
    };
    await addRun(db, "downloads", "queued");
    const result = await runImport({
      ...importInput(db, store, "downloads", fetchPage),
      source: "public",
      hostIntervalMs: 0
    });
    if (!result.snapshotId)
      throw Error((await db.select().from(importRun))[0]?.error ?? "Missing import");
    const storagePrefix = snapshotPrefix("site", result.snapshotId);
    const preview = await openPublicFile(store, storagePrefix, "/guide");
    expect(preview?.contentType).toBe("application/pdf");
    await reviewStoredPublish({ store, storagePrefix, mode: "import" });
    await syncLive(store, { siteId: "site", storagePrefix });
    const download = await get(livePrefix("site") + "guide/index.html");
    expect(download?.contentType).toBe("application/pdf");
    expect(hashBytes(download!.body)).toBe(hashBytes(pdf));
    const style = await get(livePrefix("site") + "site.css");
    const tail = Buffer.from(style!.body.subarray(-180)).toString();
    expect(tail).toContain("url(/assets/hosted/");
    expect(tail).toContain("#icon) /* ✓ */");
  } finally {
    await client.close();
  }
});
