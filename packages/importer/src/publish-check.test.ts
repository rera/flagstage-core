import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { analyticsStamp, withAnalytics } from "@flagstage/analytics";
import { account, importRun, site, snapshot, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import {
  commitSourceTree,
  readPublicFile,
  readSourceFiles,
  readSourceManifest,
  snapshotPrefix,
  type BlobStore,
  type StoredObject
} from "@flagstage/storage";

import { materializeOutput, type StepRunner } from "@flagstage/publish";

import { addBaseline } from "./baseline";
import { approveImport, extractSharedBlocks, scaffoldSite, storeImport } from "./index";
import type { CapturedFile, ImportResult } from "./types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PARAGRAPH = "The north gate closes at dusk after the last tram.";

function memoryStore(): BlobStore & { files: Map<string, StoredObject> } {
  const files = new Map<string, StoredObject>();
  return {
    files,
    async put(key, body, contentType) {
      files.set(key, {
        body: new Uint8Array(body),
        contentType: contentType ?? "application/octet-stream"
      });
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
    const sqlText = readFileSync(join(root, file), "utf8");
    for (const statement of sqlText.split("--> statement-breakpoint")) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
}

function page(path: string, active: string, main: string): { path: string; html: string } {
  const home = active === "/" ? `<a href="/" class="current">Home</a>` : `<a href="/">Home</a>`;
  const news =
    active === "/news"
      ? `<a href="/news" class="active" aria-current="page">News</a>`
      : `<a href="/news">News</a>`;
  return {
    path,
    html: `<!doctype html><html><head><title>Page</title></head><body>
<header class="site-header">${home}${news}Grove header</header>
${main}
<footer>Grove footer</footer>
</body></html>`
  };
}

function captured(path: string, html: string): CapturedFile {
  return { path, body: encoder.encode(html), contentType: "text/html; charset=utf-8" };
}

const LEGACY_HITS = [
  {
    page: "index.html",
    kind: "form-action",
    detail: 'Form action "https://forms.example.co.uk/join" still points at the imported site.'
  },
  {
    page: "index.html",
    kind: "formaction",
    detail: 'Button formaction "https://example.co.uk/save" still points at the imported site.'
  },
  {
    page: "index.html",
    kind: "form-action",
    detail: 'Form action "/search" still points at the imported site.'
  }
];

function legacyOf(report: unknown) {
  return (
    report as {
      legacyForms?: Array<{ page: string; kind: string; detail: string }>;
    }
  ).legacyForms;
}

function imported(pages: Array<{ path: string; html: string }>): ImportResult {
  return {
    pages: pages.map((item) => captured(item.path, item.html)),
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
}

/** Replace `index.html` in a stored snapshot, the way a hand-edited source would differ. */
/** Rewrites the stored snapshot's page and builds its output again, as the code that writes a snapshot does. */
async function rewritePage(store: BlobStore, siteId: string, snapshotId: string, html: string) {
  const storagePrefix = snapshotPrefix(siteId, snapshotId);
  const files = await readSourceFiles(store, storagePrefix);
  files.set("index.html", encoder.encode(html));
  await commitSourceTree(store, {
    siteId,
    storagePrefix,
    parent: await readSourceManifest(store, storagePrefix),
    files
  });
  await materializeOutput({ store, siteId, storagePrefix });
}

/** A later snapshot of the site whose `index.html` is `html`, as an edit would write it. */
async function editedSnapshot(
  db: Database,
  store: BlobStore,
  siteId: string,
  parentId: string,
  html: string
): Promise<string> {
  const id = randomUUID();
  const storagePrefix = snapshotPrefix(siteId, id);
  const parentPrefix = snapshotPrefix(siteId, parentId);
  const files = await readSourceFiles(store, parentPrefix);
  files.set("index.html", encoder.encode(html));
  const committed = await commitSourceTree(store, {
    siteId,
    storagePrefix,
    parent: await readSourceManifest(store, parentPrefix),
    files
  });
  await db.insert(snapshot).values({
    id,
    siteId,
    parentSnapshotId: parentId,
    kind: "edit",
    storagePrefix,
    fileCount: committed.fileCount,
    bytes: committed.bytes
  });
  return id;
}

async function readPage(store: BlobStore, siteId: string, snapshotId: string): Promise<string> {
  const files = await readSourceFiles(store, snapshotPrefix(siteId, snapshotId));
  return decoder.decode(files.get("index.html"));
}

describe("publish checks on go-live", () => {
  it("covers a crawled page that the build replaces with a generated listing", () => {
    const page = { path: "news/index.html", html: "<h1>News</h1><p>Card 01</p>" };
    const result = addBaseline(
      {
        pages: [
          captured(page.path, page.html),
          captured(
            ".flagstage/listings.json",
            JSON.stringify({
              groups: [{ landing: "/news/index.html", output: "/news/page/{n}.html" }]
            })
          )
        ],
        redirects: [],
        assets: [],
        forms: [],
        report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
        stats: { pages: 1, assets: 0 }
      },
      [page]
    );
    const baseline = JSON.parse(
      decoder.decode(result.pages.find((file) => file.path.endsWith("baseline.json"))?.body)
    ) as { covered: Array<{ path: string; by: string }> };
    expect(baseline.covered).toEqual([{ path: "news/index.html", by: "listing" }]);
    const covered = JSON.parse(
      decoder.decode(result.pages.find((file) => file.path.endsWith("covered.json"))?.body)
    ) as { paths: string[] };
    expect(covered.paths).toEqual(["news/index.html"]);
  });

  it("times each phase, stops before the switch when blocked, and can leave the status to the caller", async () => {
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
    const originals = [page("index.html", "/", `<main><h1>Home</h1><p>${PARAGRAPH}</p></main>`)];
    const result = addBaseline(
      await scaffoldSite(extractSharedBlocks(imported(originals))),
      originals
    );
    const store = memoryStore();
    const stored = await storeImport({ db, store, siteId: "site-1", importRunId: "run-1", result });
    await db.update(site).set({ status: "publishing" }).where(eq(site.id, "site-1"));
    const phases: string[] = [];
    const step: StepRunner = async (name, work) => {
      phases.push(name);
      return work();
    };

    const body = await readPage(store, "site-1", stored.snapshotId);
    await rewritePage(store, "site-1", stored.snapshotId, body.replace(`<p>${PARAGRAPH}</p>`, ""));
    const blocked = await approveImport({
      db,
      store,
      siteId: "site-1",
      snapshotId: stored.snapshotId,
      step,
      holdStatus: true,
      beforeLive: async () => undefined
    });
    expect(blocked.ok).toBe(false);
    expect(phases).toEqual(["build-output", "review"]);

    phases.length = 0;
    await rewritePage(store, "site-1", stored.snapshotId, body);
    const published = await approveImport({
      db,
      store,
      siteId: "site-1",
      snapshotId: stored.snapshotId,
      step,
      holdStatus: true,
      beforeLive: async () => undefined,
      invalidate: async () => undefined
    });
    expect(published.ok).toBe(true);
    expect(phases).toEqual(["build-output", "review", "edge-rules", "switch", "sync-live"]);
    const rows = await db.select().from(site).where(eq(site.id, "site-1"));
    expect(rows[0]?.currentSnapshotId).toBe(stored.snapshotId);
    expect(rows[0]?.status).toBe("publishing");
  });

  it("blocks the first publish when content is missing, then warns and publishes on a later edit", async () => {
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
    const home = page(
      "index.html",
      "/",
      `<main><h1>Home</h1><p>${PARAGRAPH}</p><img src="/img/heron.jpg" alt="Heron"></main>`
    );
    const about = page(
      "about/index.html",
      "/news",
      "<main><h1>About</h1><p>The east meadow keeps a second paragraph for this page.</p></main>"
    );
    const originals = [home, about];
    const result = addBaseline(
      await scaffoldSite(extractSharedBlocks(imported(originals))),
      originals
    );
    const store = memoryStore();
    const stored = await storeImport({
      db,
      store,
      siteId: "site-1",
      importRunId: "run-1",
      result
    });
    const hostMap = join(mkdtempSync(join(tmpdir(), "publish-check-map-")), "hostmap.json");

    const intact = await approveImport({
      db,
      store,
      siteId: "site-1",
      snapshotId: stored.snapshotId,
      host: "parks.localhost",
      hostMapPath: hostMap
    });
    expect(intact.ok).toBe(true);
    expect(intact.checks.blocked).toBe(false);
    expect(intact.checks.missing).toEqual([]);
    expect(intact.checks.drift).toEqual([]);

    await db
      .update(site)
      .set({ currentSnapshotId: null, status: "preview" })
      .where(eq(site.id, "site-1"));
    const body = await readPage(store, "site-1", stored.snapshotId);
    await rewritePage(
      store,
      "site-1",
      stored.snapshotId,
      body.replace(`<p>${PARAGRAPH}</p>`, "").replace('<img src="/img/heron.jpg" alt="Heron">', "")
    );
    const blocked = await approveImport({
      db,
      store,
      siteId: "site-1",
      snapshotId: stored.snapshotId,
      host: "parks.localhost",
      hostMapPath: hostMap
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.checks.blocked).toBe(true);
    expect(blocked.checks.missing).toEqual([
      { page: "index.html", kind: "text", detail: `missing text "${PARAGRAPH}"` },
      { page: "index.html", kind: "image", detail: "missing image /img/heron.jpg" }
    ]);
    const afterBlock = await db.select().from(site).where(eq(site.id, "site-1"));
    expect(afterBlock[0]?.currentSnapshotId).toBeNull();
    expect(afterBlock[0]?.status).toBe("preview");
    const report = await db.select().from(importRun).where(eq(importRun.id, "run-1"));
    expect(report[0]?.fidelityReport).toMatchObject({
      publishChecks: [
        { page: "index.html", kind: "text", detail: `missing text "${PARAGRAPH}"` },
        { page: "index.html", kind: "image", detail: "missing image /img/heron.jpg" }
      ]
    });

    await rewritePage(store, "site-1", stored.snapshotId, body);
    const live = await approveImport({
      db,
      store,
      siteId: "site-1",
      snapshotId: stored.snapshotId,
      host: "parks.localhost",
      hostMapPath: hostMap
    });
    expect(live.ok).toBe(true);
    expect(live.checks.missing).toEqual([]);

    const edited = await editedSnapshot(
      db,
      store,
      "site-1",
      stored.snapshotId,
      body.replace(`<p>${PARAGRAPH}</p>`, "").replace('<img src="/img/heron.jpg" alt="Heron">', "")
    );
    const warned = await approveImport({
      db,
      store,
      siteId: "site-1",
      snapshotId: edited,
      host: "parks.localhost",
      hostMapPath: hostMap
    });
    expect(warned.ok).toBe(true);
    expect(warned.checks.blocked).toBe(false);
    expect(warned.checks.missing).toEqual([
      { page: "index.html", kind: "text", detail: `missing text "${PARAGRAPH}"` },
      { page: "index.html", kind: "image", detail: "missing image /img/heron.jpg" }
    ]);
    const afterWarn = await db.select().from(site).where(eq(site.id, "site-1"));
    expect(afterWarn[0]?.currentSnapshotId).toBe(edited);
    expect(afterWarn[0]?.status).toBe("live");
    await client.close();
  });

  it("runs beforeLive on the built output and stays off the live tree when it throws", async () => {
    const client = new PGlite();
    await applyMigrations(client);
    const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
    await db.insert(account).values({ id: "acct-gate", name: "Gate", slug: "gate" });
    await db.insert(site).values({
      id: "site-gate",
      accountId: "acct-gate",
      name: "Gate",
      slug: "gate",
      sourceUrl: "https://example.test",
      status: "importing"
    });
    await db.insert(importRun).values({
      id: "run-gate",
      siteId: "site-gate",
      sourceUrl: "https://example.test",
      status: "running"
    });
    const store = memoryStore();
    const stored = await storeImport({
      db,
      store,
      siteId: "site-gate",
      importRunId: "run-gate",
      result: imported([page("index.html", "/", `<main><h1>Gate</h1><p>${PARAGRAPH}</p></main>`)])
    });
    const seen: Array<string | null> = [];
    await expect(
      approveImport({
        db,
        store,
        siteId: "site-gate",
        snapshotId: stored.snapshotId,
        beforeLive: async (storagePrefix) => {
          const built = await readPublicFile(store, storagePrefix, "/");
          seen.push(built ? decoder.decode(built.body) : null);
          throw new Error("edge rules do not fit");
        }
      })
    ).rejects.toThrow("edge rules do not fit");
    expect(seen[0]).toContain("<h1>Gate</h1>");
    const after = await db.select().from(site).where(eq(site.id, "site-gate"));
    expect(after[0]?.currentSnapshotId).toBeNull();
    expect([...store.files.keys()].filter((key) => key.startsWith("live/"))).toEqual([]);
    await client.close();
  });

  it("goes live when a form still posts to the imported site, and keeps that list", async () => {
    const client = new PGlite();
    await applyMigrations(client);
    const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
    await db.insert(account).values({ id: "acct-legacy", name: "Grove", slug: "grove" });
    await db.insert(site).values({
      id: "site-legacy",
      accountId: "acct-legacy",
      name: "Grove",
      slug: "grove",
      sourceUrl: "https://www.example.co.uk",
      status: "importing"
    });
    await db.insert(importRun).values({
      id: "run-legacy",
      siteId: "site-legacy",
      sourceUrl: "https://www.example.co.uk",
      status: "running"
    });
    const bad = `<!doctype html><html><body><h1>Grove</h1>
<form action="https://forms.example.co.uk/join" method="post"><input type="email" name="email"></form>
<form action="https://formspree.io/f/abc" method="post"><input type="email" name="email"></form>
<form action="https://other.co.uk/join" method="post"><button type="submit" formaction="https://example.co.uk/save">Save</button></form>
<form action="/search" method="get"><input type="search" name="q"></form>
</body></html>`;
    const clean = `<!doctype html><html><body><h1>Grove</h1>
<form action="https://formspree.io/f/abc" method="post"><input type="email" name="email"></form>
<form action="http://localhost:3000/f/site-legacy/home-1" method="post"><input type="text" name="name"></form>
</body></html>`;
    const store = memoryStore();
    const hostMap = join(mkdtempSync(join(tmpdir(), "publish-legacy-")), "hostmap.json");
    const stored = await storeImport({
      db,
      store,
      siteId: "site-legacy",
      importRunId: "run-legacy",
      result: imported([{ path: "index.html", html: bad }])
    });
    const noted = await db.select().from(importRun).where(eq(importRun.id, "run-legacy"));
    expect(legacyOf(noted[0]?.fidelityReport)).toEqual(LEGACY_HITS);
    const published = await approveImport({
      db,
      store,
      siteId: "site-legacy",
      snapshotId: stored.snapshotId,
      host: "grove.localhost",
      hostMapPath: hostMap
    });
    expect(published.ok).toBe(true);
    expect(published.checks.blocked).toBe(false);
    expect(published.checks.missing).toEqual([]);
    const live = await db.select().from(site).where(eq(site.id, "site-legacy"));
    expect(live[0]?.currentSnapshotId).toBe(stored.snapshotId);
    expect(live[0]?.status).toBe("live");
    const kept = await db.select().from(importRun).where(eq(importRun.id, "run-legacy"));
    expect(legacyOf(kept[0]?.fidelityReport)).toEqual(LEGACY_HITS);
    const reportText = JSON.stringify(kept[0]?.fidelityReport);
    expect(reportText).not.toContain("formspree.io");
    expect(reportText).not.toContain("other.co.uk");
    expect(reportText).not.toContain("publishChecks");

    await rewritePage(store, "site-legacy", stored.snapshotId, clean);
    const clearedRun = await approveImport({
      db,
      store,
      siteId: "site-legacy",
      snapshotId: stored.snapshotId,
      host: "grove.localhost",
      hostMapPath: hostMap
    });
    expect(clearedRun.ok).toBe(true);
    expect(clearedRun.checks.blocked).toBe(false);
    const cleared = await db.select().from(importRun).where(eq(importRun.id, "run-legacy"));
    expect(cleared[0]?.fidelityReport).not.toMatchObject({ legacyForms: expect.anything() });
    await client.close();
  });

  describe("the analytics beacon", () => {
    const beacon = (siteId: string) => `src="https://app.example/a.js" data-site="${siteId}"`;

    async function imported_(appOrigin: string | undefined, enabled?: boolean) {
      const client = new PGlite();
      await applyMigrations(client);
      const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
      await db.insert(account).values({ id: "acct-b", name: "Beacon", slug: "beacon" });
      await db.insert(site).values({
        id: "site-b",
        accountId: "acct-b",
        name: "Beacon",
        slug: "beacon",
        status: "importing",
        ...(enabled === undefined ? {} : { analyticsEnabled: enabled })
      });
      await db.insert(importRun).values({
        id: "run-b",
        siteId: "site-b",
        sourceUrl: "https://example.test",
        status: "running"
      });
      const store = memoryStore();
      const result: ImportResult = {
        ...imported([
          { path: "index.html", html: "<html><body><h1>Home</h1></body></html>" },
          { path: "about/index.html", html: "<html><body><h1>About</h1></body></html>" },
          { path: "_inc/header.html", html: "<header>Header</header>" }
        ]),
        assets: [
          { path: "assets/site.css", body: encoder.encode("body{}"), contentType: "text/css" }
        ]
      };
      const stored = await storeImport({
        db,
        store,
        siteId: "site-b",
        importRunId: "run-b",
        result,
        appOrigin
      });
      const prefix = snapshotPrefix("site-b", stored.snapshotId);
      return { client, store, prefix, files: await readSourceFiles(store, prefix) };
    }

    it("is on every page of an import, and the import records the setting it used", async () => {
      const { client, store, prefix, files } = await imported_("https://app.example");
      try {
        expect(decoder.decode(files.get("index.html"))).toContain(beacon("site-b"));
        expect(decoder.decode(files.get("about/index.html"))).toContain(beacon("site-b"));
        expect(decoder.decode(files.get("_inc/header.html"))).not.toContain("a.js");
        expect(decoder.decode(files.get("assets/site.css"))).toBe("body{}");
        expect((await readSourceManifest(store, prefix))?.meta).toEqual({
          analytics: analyticsStamp(true, "https://app.example")
        });
        const built = await readPublicFile(store, prefix, "/about/");
        expect(decoder.decode(built?.body)).toContain(beacon("site-b"));
      } finally {
        await client.close();
      }
    });

    it("is the same bytes an edit would write, so the first edit changes nothing else", async () => {
      const { client, files } = await imported_("https://app.example");
      try {
        const again = withAnalytics(files, true, "https://app.example", "site-b");
        for (const [path, body] of files) {
          expect(Buffer.compare(again.get(path) ?? new Uint8Array(), body)).toBe(0);
        }
      } finally {
        await client.close();
      }
    });

    it("is left off when the site has analytics off", async () => {
      const { client, store, prefix, files } = await imported_("https://app.example", false);
      try {
        expect(decoder.decode(files.get("index.html"))).not.toContain("a.js");
        expect((await readSourceManifest(store, prefix))?.meta).toEqual({
          analytics: analyticsStamp(false, "https://app.example")
        });
      } finally {
        await client.close();
      }
    });

    it("is not added, and no setting is recorded, when the caller names no origin", async () => {
      const { client, store, prefix, files } = await imported_(undefined);
      try {
        expect(decoder.decode(files.get("index.html"))).not.toContain("a.js");
        expect((await readSourceManifest(store, prefix))?.meta).toBeUndefined();
      } finally {
        await client.close();
      }
    });
  });
});
