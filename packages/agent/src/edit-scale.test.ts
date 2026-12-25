import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { analyticsStamp, injectAnalytics } from "@flagstage/analytics";
import { account, changeRequest, site, snapshot, user, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import { materializeOutput, rollbackTo, syncLive } from "@flagstage/publish";
import {
  CountingBlobStore,
  MemoryBlobStore,
  commitSourceTree,
  livePrefix,
  readSourceFiles,
  snapshotPrefix,
  sourceManifestKey,
  sourcePrefix
} from "@flagstage/storage";

import { approveChange, commitSiteFiles, postMessage, readSiteFiles } from "./index";
import type { AgentRunner } from "./subprocess";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SITE = "site-1";
const TARGET = "page-7/index.html";

async function migrate(client: PGlite) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0014_import_run_task.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0012_site_alerts.sql",
    "0006_edit_settings.sql",
    "0009_site_roles_skills.sql",
    "0016_user_profile.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
}

const ORIGIN = "https://app.example";

/** Bytes of filler per page and per asset, so a benchmark can use the size of a real site. */
let padding = { page: 0, asset: 0 };

function pageHtml(index: number, beacon: boolean): string {
  const filler = padding.page > 0 ? `<!-- ${"x".repeat(padding.page)} -->` : "";
  const body = `<html><body><!--#include virtual="/_inc/header.html" --><h1>Page ${index}</h1>${filler}</body></html>`;
  return beacon ? injectAnalytics(body, ORIGIN, SITE, true) : body;
}

function assetBytes(index: number): Uint8Array {
  const bytes = new Uint8Array(Math.max(3, padding.asset));
  bytes[0] = index % 251;
  bytes[1] = Math.floor(index / 251) % 251;
  bytes[2] = Math.floor(index / 63001) % 251;
  return bytes;
}

/** The pages carry the analytics beacon when `beacon` is set, the way an import writes them now. */
function siteFiles(pages: number, beacon = true): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  files.set("_inc/header.html", encoder.encode("<header>Header</header>"));
  files.set(".flagstage/skills/site/SKILL.md", encoder.encode("---\nname: site\n---\n\nSkill\n"));
  const home = "<html><body><h1>Home</h1></body></html>";
  files.set(
    "index.html",
    encoder.encode(beacon ? injectAnalytics(home, ORIGIN, SITE, true) : home)
  );
  for (let index = 0; index < pages; index += 1) {
    files.set(`page-${index}/index.html`, encoder.encode(pageHtml(index, beacon)));
    files.set(`assets/a-${index}.png`, assetBytes(index));
  }
  return files;
}

/** Returns the whole workspace it was given, as an editor that does not know about partial results does. */
const editor: AgentRunner = {
  name: "subprocess",
  async edit(files, request, _guidance, context) {
    const next = new Map(files);
    const original = files.get(TARGET) ?? (await context?.source?.read(TARGET));
    if (!original) throw new Error("The page is not in the snapshot.");
    next.set(TARGET, encoder.encode(decoder.decode(original).replace("</h1>", ` ${request}</h1>`)));
    return { changed: true, files: next };
  }
};

async function database(client: PGlite): Promise<Database> {
  await migrate(client);
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  const now = new Date();
  await db.insert(user).values({
    id: "user-1",
    name: "Ada",
    email: "ada@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now
  });
  await db.insert(account).values({ id: "acct-1", name: "Digital", slug: "digital" });
  await db.insert(site).values({
    id: SITE,
    accountId: "acct-1",
    name: "Fixture",
    slug: "fixture",
    status: "live"
  });
  return db;
}

async function goLive(db: Database, id: string, prefix: string, files: number, bytes: number) {
  await db.insert(snapshot).values({
    id,
    siteId: SITE,
    kind: "import",
    storagePrefix: prefix,
    fileCount: files,
    bytes
  });
  await db.update(site).set({ currentSnapshotId: id }).where(eq(site.id, SITE));
}

/**
 * A live snapshot stored the way this version stores one. `stamped: false` is a
 * snapshot from before the beacon setting was recorded, with no beacon on its pages.
 */
async function seedManifest(
  db: Database,
  mem: MemoryBlobStore,
  pages: number,
  options: { stamped?: boolean } = {}
) {
  const stamped = options.stamped ?? true;
  const id = "snap-live";
  const prefix = snapshotPrefix(SITE, id);
  const committed = await commitSourceTree(mem, {
    siteId: SITE,
    storagePrefix: prefix,
    parent: null,
    files: siteFiles(pages, stamped),
    ...(stamped ? { meta: { analytics: analyticsStamp(true, ORIGIN) } } : {})
  });
  await materializeOutput({ store: mem, siteId: SITE, storagePrefix: prefix });
  await syncLive(mem, { siteId: SITE, storagePrefix: prefix });
  await goLive(db, id, prefix, committed.fileCount, committed.bytes);
  return { id, prefix };
}

/** A live snapshot stored as a plain `src/` tree, the way every snapshot was stored before manifests. */
async function seedLegacy(db: Database, mem: MemoryBlobStore, pages: number) {
  const id = "snap-legacy";
  const prefix = snapshotPrefix(SITE, id);
  const files = siteFiles(pages);
  for (const [path, body] of files) await mem.put(`${sourcePrefix(prefix)}${path}`, body);
  await materializeOutput({ store: mem, siteId: SITE, storagePrefix: prefix });
  await syncLive(mem, { siteId: SITE, storagePrefix: prefix });
  await goLive(db, id, prefix, files.size, 0);
  return { id, prefix };
}

type Measured = {
  editPeakHeap: number;
  publishPeakHeap: number;
  edit: CountingBlobStore["counts"];
  editPuts: string[];
  publish: CountingBlobStore["counts"];
  publishCopies: string[];
  publishDeletes: string[];
  publicPrefix: string;
  changed: string[];
  draftId: string;
};

async function editAndPublish(
  db: Database,
  store: CountingBlobStore,
  request: string,
  options: { runner?: AgentRunner; workspace?: { fullBelowPages: number } } = {}
): Promise<Measured> {
  store.reset();
  await postMessage({
    db,
    store,
    siteId: SITE,
    userId: "user-1",
    body: request,
    appOrigin: ORIGIN,
    runner: options.runner ?? editor,
    workspace: options.workspace
  });
  const edit = { ...store.counts };
  const editPeakHeap = store.peakHeapBytes;
  const editPuts = [...store.puts];
  const drafts = await db.select().from(site).where(eq(site.id, SITE));
  const draftId = drafts[0]?.draftSnapshotId ?? "";
  store.reset();
  const requests = (await db.select().from(changeRequest)).filter(
    (row) => row.status === "preview_ready"
  );
  const published = await approveChange({
    db,
    store,
    changeRequestId: requests.at(-1)?.id ?? "",
    actorUserId: "user-1",
    host: "fixture.localhost",
    hostMapPath: join(mkdtempSync(join(tmpdir(), "scale-map-")), "hostmap.json"),
    runner: options.runner ?? editor
  });
  expect(published.ok).toBe(true);
  return {
    editPeakHeap,
    publishPeakHeap: store.peakHeapBytes,
    edit,
    editPuts,
    publish: { ...store.counts },
    publishCopies: [...store.copies],
    publishDeletes: [...store.deletes],
    publicPrefix: published.ok ? published.publicPrefix : "",
    changed: published.ok ? published.live.changed : [],
    draftId
  };
}

const SIZES = process.env.FLAGSTAGE_BENCH_PAGES
  ? [Number(process.env.FLAGSTAGE_BENCH_PAGES)]
  : [20, 80];

describe("a one-page edit and publish touch what changed", () => {
  it("stores one page and publishes one file however big the site is", async () => {
    const seen: Array<{ pages: number; edit: Measured["edit"]; publish: Measured["publish"] }> = [];
    const publishes: Array<Measured["publish"]> = [];
    for (const pages of SIZES) {
      const client = new PGlite();
      try {
        const db = await database(client);
        const mem = new MemoryBlobStore();
        const store = new CountingBlobStore(mem);
        await seedManifest(db, mem, pages);
        const measured = await editAndPublish(db, store, "warmer");

        const blobWrites = measured.editPuts.filter((key) => key.startsWith(`blobs/${SITE}/`));
        expect(blobWrites).toHaveLength(2);
        expect(measured.editPuts.some((key) => key.includes("/src/"))).toBe(false);
        expect(measured.editPuts.some((key) => key.includes("/out/"))).toBe(false);
        expect(
          measured.editPuts.filter((key) => key.endsWith(sourceManifestKey("").slice(1)))
        ).toHaveLength(1);
        expect(measured.edit.copy).toBe(0);

        expect(measured.changed).toEqual([TARGET]);
        expect(measured.publishCopies).toEqual([`${livePrefix(SITE)}${TARGET}`]);
        expect(measured.publish.copy).toBe(1);
        expect(measured.publish.get).toBeLessThanOrEqual(18);
        expect(measured.publish.list).toBe(0);
        publishes.push(measured.publish);
        seen.push({ pages, edit: measured.edit, publish: measured.publish });
      } finally {
        await client.close();
      }
    }
    const [small, large] = publishes;
    if (small && large) {
      expect(large.get).toBe(small.get);
      expect(large.put).toBe(small.put);
      expect(large.copy).toBe(small.copy);
    }
    if (process.env.FLAGSTAGE_BENCH_REPORT) {
      console.info(JSON.stringify(seen));
    }
  }, 120_000);

  it("serves from the same prefix after every publish, so unchanged pages keep their cache keys", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      const store = new CountingBlobStore(mem);
      await seedManifest(db, mem, 12);
      const first = await editAndPublish(db, store, "first");
      const second = await editAndPublish(db, store, "second");
      expect(first.publicPrefix).toBe(livePrefix(SITE));
      expect(second.publicPrefix).toBe(livePrefix(SITE));
      expect(second.publishCopies).toEqual([`${livePrefix(SITE)}${TARGET}`]);
      const home = decoder.decode((await mem.get(`${livePrefix(SITE)}index.html`))?.body);
      expect(home).toContain("<h1>Home</h1>");
      const target = decoder.decode((await mem.get(`${livePrefix(SITE)}${TARGET}`))?.body);
      expect(target).toContain("first");
      expect(target).toContain("second");
    } finally {
      await client.close();
    }
  });

  it("keeps the previous snapshot intact, so rolling back restores its files", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      const store = new CountingBlobStore(mem);
      const live = await seedManifest(db, mem, 12);
      const before = await readSourceFiles(mem, live.prefix);
      const measured = await editAndPublish(db, store, "warmer");
      const draftRows = await db.select().from(snapshot).where(eq(snapshot.id, measured.draftId));
      const edited = await readSourceFiles(mem, draftRows[0]?.storagePrefix ?? "");
      expect(decoder.decode(edited.get(TARGET))).toContain("warmer");
      expect(decoder.decode((await mem.get(`${livePrefix(SITE)}${TARGET}`))?.body)).toContain(
        "warmer"
      );
      const after = await readSourceFiles(mem, live.prefix);
      expect([...after.keys()]).toEqual([...before.keys()]);
      expect(decoder.decode(after.get(TARGET))).not.toContain("warmer");

      const rolled = await rollbackTo({
        db,
        siteId: SITE,
        toSnapshotId: live.id,
        actorUserId: "user-1"
      });
      expect(rolled.ok).toBe(true);
      store.reset();
      const synced = await syncLive(store, { siteId: SITE, storagePrefix: live.prefix });
      expect(synced.changed).toEqual([TARGET]);
      expect(store.counts.copy).toBe(1);
      const page = await mem.get(`${livePrefix(SITE)}${TARGET}`);
      expect(decoder.decode(page?.body)).not.toContain("warmer");
      expect(decoder.decode(page?.body)).toContain("<header>Header</header>");
    } finally {
      await client.close();
    }
  });

  it("carries a snapshot stored as a src/ tree over once, then stores only changes", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      const store = new CountingBlobStore(mem);
      await seedLegacy(db, mem, 10);
      const first = await editAndPublish(db, store, "first");
      const blobPuts = first.editPuts.filter((key) => key.startsWith(`blobs/${SITE}/`));
      expect(first.edit.copy).toBeGreaterThan(10);
      expect(blobPuts).toHaveLength(2);
      expect(first.editPuts.some((key) => key.includes("/src/"))).toBe(false);
      expect(first.changed).toEqual([TARGET]);
      const second = await editAndPublish(db, store, "second");
      expect(second.editPuts.filter((key) => key.startsWith(`blobs/${SITE}/`))).toHaveLength(2);
      expect(second.publish.copy).toBe(1);
    } finally {
      await client.close();
    }
  });
});

/** An editor that reads the one page it wants from the snapshot, as the edit tools do, and returns only that page. */
function readingEditor(started: number[]): AgentRunner {
  return {
    name: "subprocess",
    async edit(files, request, _guidance, context) {
      started.push(files.size);
      const original = files.get(TARGET) ?? (await context?.source?.read(TARGET));
      if (!original) throw new Error("The page is not in the snapshot.");
      const html = decoder.decode(original);
      return {
        changed: true,
        files: new Map([[TARGET, encoder.encode(html.replace("</h1>", ` ${request}</h1>`))]]),
        removed: [],
        partial: true
      };
    }
  };
}

const PARTIAL = { fullBelowPages: 5 };

describe("a one-page edit with part of the site loaded", () => {
  it("starts with, reads and writes the same files however big the site is", async () => {
    const started: number[] = [];
    const edits: Array<Measured["edit"]> = [];
    const publishes: Array<Measured["publish"]> = [];
    for (const pages of [20, 80]) {
      const client = new PGlite();
      try {
        const db = await database(client);
        const mem = new MemoryBlobStore();
        const store = new CountingBlobStore(mem);
        await seedManifest(db, mem, pages);
        const measured = await editAndPublish(db, store, "warmer", {
          runner: readingEditor(started),
          workspace: PARTIAL
        });
        expect(measured.changed).toEqual([TARGET]);
        edits.push(measured.edit);
        publishes.push(measured.publish);
        expect(measured.edit.get).toBeLessThan(30);
        expect(measured.edit.list).toBe(1);
        expect(measured.edit.copy).toBe(0);
        expect(measured.publish.get).toBeLessThanOrEqual(18);
        expect(measured.editPuts.filter((key) => key.startsWith(`blobs/${SITE}/`))).toHaveLength(2);
      } finally {
        await client.close();
      }
    }
    expect(started[1]).toBe(started[0]);
    expect(started[0]).toBeLessThan(10);
    for (const key of ["get", "put", "copy", "list", "delete"] as const) {
      expect(edits[1]?.[key]).toBe(edits[0]?.[key]);
      expect(publishes[1]?.[key]).toBe(publishes[0]?.[key]);
    }
  }, 120_000);

  it("gives the same site as handing the editor every page", async () => {
    const results: string[] = [];
    for (const workspace of [PARTIAL, { fullBelowPages: 1000 }]) {
      const client = new PGlite();
      try {
        const db = await database(client);
        const mem = new MemoryBlobStore();
        await seedManifest(db, mem, 12);
        await postMessage({
          db,
          store: mem,
          siteId: SITE,
          userId: "user-1",
          body: "warmer page-7",
          appOrigin: ORIGIN,
          runner: editor,
          workspace
        });
        const rows = await db.select().from(site).where(eq(site.id, SITE));
        const draft = await db
          .select()
          .from(snapshot)
          .where(eq(snapshot.id, rows[0]?.draftSnapshotId ?? ""));
        const files = await readSourceFiles(mem, draft[0]?.storagePrefix ?? "");
        results.push(
          JSON.stringify([...files].map(([path, body]) => [path, decoder.decode(body)]))
        );
      } finally {
        await client.close();
      }
    }
    expect(results[0]).toBe(results[1]);
    expect(results[0]).toContain("warmer page-7");
  });

  it("hands a small site over whole, as before", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      await seedManifest(db, mem, 12);
      const started: number[] = [];
      await postMessage({
        db,
        store: mem,
        siteId: SITE,
        userId: "user-1",
        body: "warmer",
        appOrigin: ORIGIN,
        runner: readingEditor(started)
      });
      expect(started[0]).toBe(siteFiles(12).size);
    } finally {
      await client.close();
    }
  });
});

describe("the analytics beacon between import and edit", () => {
  const pagesOf = async (mem: MemoryBlobStore, db: Database) => {
    const rows = await db.select().from(site).where(eq(site.id, SITE));
    const draft = await db
      .select()
      .from(snapshot)
      .where(eq(snapshot.id, rows[0]?.draftSnapshotId ?? ""));
    return readSourceFiles(mem, draft[0]?.storagePrefix ?? "");
  };
  const blobWrites = (measured: Measured) =>
    measured.editPuts.filter((key) => key.startsWith(`blobs/${SITE}/`)).length;

  it("rewrites only the edited page on the first edit after an import that carried the beacon", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      await seedManifest(db, mem, 30);
      const measured = await editAndPublish(db, new CountingBlobStore(mem), "warmer", {
        runner: readingEditor([]),
        workspace: PARTIAL
      });
      expect(blobWrites(measured)).toBe(2);
    } finally {
      await client.close();
    }
  });

  it("brings every page up to date once when the snapshot predates the record, then touches only edited pages", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      const store = new CountingBlobStore(mem);
      await seedManifest(db, mem, 30, { stamped: false });
      const first = await editAndPublish(db, store, "first", {
        runner: readingEditor([]),
        workspace: PARTIAL
      });
      expect(blobWrites(first)).toBeGreaterThan(30);
      const files = await pagesOf(mem, db);
      for (const [path, body] of files) {
        if (!path.endsWith(".html") || path.startsWith("_") || path.startsWith(".")) continue;
        expect(decoder.decode(body)).toContain(`src="${ORIGIN}/a.js" data-site="${SITE}"`);
      }
      const second = await editAndPublish(db, store, "second", {
        runner: readingEditor([]),
        workspace: PARTIAL
      });
      expect(blobWrites(second)).toBe(2);
    } finally {
      await client.close();
    }
  });

  it("strips the beacon from every page once when analytics is turned off", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      const store = new CountingBlobStore(mem);
      await seedManifest(db, mem, 12);
      await db.update(site).set({ analyticsEnabled: false }).where(eq(site.id, SITE));
      const first = await editAndPublish(db, store, "first", {
        runner: readingEditor([]),
        workspace: PARTIAL
      });
      expect(blobWrites(first)).toBeGreaterThan(12);
      for (const [path, body] of await pagesOf(mem, db)) {
        if (path.endsWith(".html") && !path.startsWith("_")) {
          expect(decoder.decode(body)).not.toContain("a.js");
        }
      }
      const second = await editAndPublish(db, store, "second", {
        runner: readingEditor([]),
        workspace: PARTIAL
      });
      expect(blobWrites(second)).toBe(2);
    } finally {
      await client.close();
    }
  });
});

describe("saving a turn part way", () => {
  it("keeps only the loaded files in the session and continues from them", async () => {
    const sessionPuts: number[] = [];
    for (const pages of [20, 80]) {
      const client = new PGlite();
      try {
        const db = await database(client);
        const mem = new MemoryBlobStore();
        const store = new CountingBlobStore(mem);
        await seedManifest(db, mem, pages);
        const timesOut: AgentRunner = {
          name: "subprocess",
          async edit() {
            throw new Error("editor timed out");
          }
        };
        store.reset();
        const saved = await postMessage({
          db,
          store,
          siteId: SITE,
          userId: "user-1",
          body: "warmer",
          appOrigin: ORIGIN,
          runner: timesOut,
          workspace: PARTIAL,
          deadlineMs: Date.now() + 3_600_000
        });
        expect(saved.continue).toBe(true);
        sessionPuts.push(
          store.puts.filter((key) => key.startsWith(`sites/${SITE}/session/`)).length
        );

        const started: number[] = [];
        const done = await postMessage({
          db,
          store,
          siteId: SITE,
          userId: "user-1",
          body: "warmer",
          appOrigin: ORIGIN,
          runner: readingEditor(started),
          workspace: PARTIAL,
          continuation: true
        });
        expect(done.previewUrl).toContain("/preview/");
        expect(started[0]).toBe((sessionPuts.at(-1) ?? 0) - 1);
        const rows = await db.select().from(site).where(eq(site.id, SITE));
        expect(rows[0]?.draftSnapshotId).toBeTruthy();
      } finally {
        await client.close();
      }
    }
    expect(sessionPuts[1]).toBe(sessionPuts[0]);
    expect(sessionPuts[0]).toBeLessThan(10);
  });

  const timesOut: AgentRunner = {
    name: "subprocess",
    async edit() {
      throw new Error("editor timed out");
    }
  };

  /** Returns the whole workspace with one page changed, as `editor` does. */
  function pageEditor(path: string): AgentRunner {
    return {
      name: "subprocess",
      async edit(files, request, _guidance, context) {
        const next = new Map(files);
        const original = files.get(path) ?? (await context?.source?.read(path));
        if (!original) throw new Error("The page is not in the snapshot.");
        next.set(
          path,
          encoder.encode(decoder.decode(original).replace("</h1>", ` ${request}</h1>`))
        );
        return { changed: true, files: next };
      }
    };
  }

  async function turn(db: Database, mem: MemoryBlobStore, body: string, runner: AgentRunner) {
    return postMessage({
      db,
      store: mem,
      siteId: SITE,
      userId: "user-1",
      body,
      appOrigin: ORIGIN,
      runner,
      workspace: PARTIAL,
      deadlineMs: Date.now() + 3_600_000,
      continuation: runner !== timesOut
    });
  }

  async function draftFiles(db: Database, mem: MemoryBlobStore) {
    const rows = await db.select().from(site).where(eq(site.id, SITE));
    const draft = await db
      .select()
      .from(snapshot)
      .where(eq(snapshot.id, rows[0]?.draftSnapshotId ?? ""));
    return readSourceFiles(mem, draft[0]?.storagePrefix ?? "");
  }

  it("does not bring back a page an earlier saved turn held", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      await seedManifest(db, mem, 12);
      await turn(db, mem, "warmer page-3", timesOut);
      await turn(db, mem, "warmer page-3", pageEditor("page-3/index.html"));
      await turn(db, mem, "cooler page-7", timesOut);
      await turn(db, mem, "cooler page-7", pageEditor(TARGET));
      const files = await draftFiles(db, mem);
      expect(decoder.decode(files.get(TARGET))).toContain("cooler page-7");
      expect(decoder.decode(files.get("page-3/index.html"))).toContain("warmer page-3");
    } finally {
      await client.close();
    }
  });

  it("starts over when the draft changed after the turn was saved", async () => {
    const client = new PGlite();
    try {
      const db = await database(client);
      const mem = new MemoryBlobStore();
      await seedManifest(db, mem, 12);
      await turn(db, mem, "warmer page-7", timesOut);
      await commitSiteFiles({
        db,
        store: mem,
        siteId: SITE,
        userId: "user-1",
        updates: new Map([
          [".flagstage/skills/site/SKILL.md", encoder.encode("---\nname: site\n---\n\nNew\n")]
        ])
      });
      await turn(db, mem, "warmer page-7", pageEditor(TARGET));
      const files = await draftFiles(db, mem);
      expect(decoder.decode(files.get(TARGET))).toContain("warmer page-7");
      expect(decoder.decode(files.get(".flagstage/skills/site/SKILL.md"))).toContain("New");
    } finally {
      await client.close();
    }
  });
});

describe("saving a skill and listing skills", () => {
  it("reads and writes the skill, not the site", async () => {
    const counts: Array<CountingBlobStore["counts"]> = [];
    for (const pages of [20, 80]) {
      const client = new PGlite();
      try {
        const db = await database(client);
        const mem = new MemoryBlobStore();
        const store = new CountingBlobStore(mem);
        await seedManifest(db, mem, pages);
        store.reset();
        const listed = await readSiteFiles(db, store, SITE, (path) =>
          path.startsWith(".flagstage/skills/")
        );
        expect([...(listed?.keys() ?? [])]).toEqual([".flagstage/skills/site/SKILL.md"]);
        expect(store.counts.get).toBe(2);
        store.reset();
        await commitSiteFiles({
          db,
          store,
          siteId: SITE,
          userId: "user-1",
          updates: new Map([
            [".flagstage/skills/site/SKILL.md", encoder.encode("---\nname: site\n---\n\nNew\n")]
          ])
        });
        counts.push({ ...store.counts });
        expect(store.counts.put).toBeLessThan(8);
        expect(store.counts.get).toBeLessThan(12);
      } finally {
        await client.close();
      }
    }
    for (const key of ["get", "put", "copy", "list", "delete"] as const) {
      expect(counts[1]?.[key]).toBe(counts[0]?.[key]);
    }
  });
});

describe.skipIf(!process.env.FLAGSTAGE_BENCH_MEMORY)("peak memory of an edit and a publish", () => {
  it("reports memory growth at realistic page sizes", async () => {
    padding = { page: 18_000, asset: 12_000 };
    const sizes = (process.env.FLAGSTAGE_BENCH_MEMORY ?? "").split(",").map(Number);
    const rows: unknown[] = [];
    try {
      for (const pages of sizes) {
        const client = new PGlite();
        try {
          const db = await database(client);
          const mem = new MemoryBlobStore(true);
          const store = new CountingBlobStore(mem, true);
          await seedManifest(db, mem, pages);
          (globalThis as { gc?: () => void }).gc?.();
          const usage = process.memoryUsage();
          const before = usage.heapUsed + usage.external;
          const measured = await editAndPublish(db, store, "warmer");
          const mb = (bytes: number) => Math.round(((bytes - before) / 1_048_576) * 10) / 10;
          rows.push({
            pages,
            objects: (await mem.list("blobs/")).length,
            editMemoryGrowthMB: mb(measured.editPeakHeap),
            publishMemoryGrowthMB: mb(measured.publishPeakHeap),
            edit: measured.edit,
            publish: measured.publish
          });
        } finally {
          await client.close();
        }
      }
    } finally {
      padding = { page: 0, asset: 0 };
    }
    console.info(JSON.stringify(rows));
  }, 900_000);
});
