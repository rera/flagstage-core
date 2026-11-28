import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { injectAnalytics } from "@flagstage/analytics";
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

import { approveChange, postMessage } from "./index";
import type { AgentRunner } from "./subprocess";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SITE = "site-1";
const TARGET = "page-7/index.html";

async function migrate(client: PGlite) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0006_edit_settings.sql",
    "0009_site_roles_skills.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
}

function pageHtml(index: number, extra = ""): string {
  const body = `<html><body><!--#include virtual="/_inc/header.html" --><h1>Page ${index}${extra}</h1></body></html>`;
  return injectAnalytics(body, "https://app.example", SITE, true);
}

function siteFiles(pages: number): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  files.set("_inc/header.html", encoder.encode("<header>Header</header>"));
  files.set(
    "index.html",
    encoder.encode(
      injectAnalytics("<html><body><h1>Home</h1></body></html>", "https://app.example", SITE, true)
    )
  );
  for (let index = 0; index < pages; index += 1) {
    files.set(`page-${index}/index.html`, encoder.encode(pageHtml(index)));
    files.set(`assets/a-${index}.png`, new Uint8Array([index % 251, index % 13, 7]));
  }
  return files;
}

const editor: AgentRunner = {
  name: "subprocess",
  async edit(files, request) {
    const next = new Map(files);
    const html = decoder.decode(files.get(TARGET));
    next.set(TARGET, encoder.encode(html.replace("</h1>", ` ${request}</h1>`)));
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

/** A live snapshot stored the way this version stores one. */
async function seedManifest(db: Database, mem: MemoryBlobStore, pages: number) {
  const id = "snap-live";
  const prefix = snapshotPrefix(SITE, id);
  const committed = await commitSourceTree(mem, {
    siteId: SITE,
    storagePrefix: prefix,
    parent: null,
    files: siteFiles(pages)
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
  request: string
): Promise<Measured> {
  store.reset();
  await postMessage({
    db,
    store,
    siteId: SITE,
    userId: "user-1",
    body: request,
    appOrigin: "https://app.example",
    runner: editor
  });
  const edit = { ...store.counts };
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
    runner: editor
  });
  expect(published.ok).toBe(true);
  return {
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
        expect(measured.publish.get).toBeLessThanOrEqual(16);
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
      expect(blobPuts.length).toBeGreaterThan(10);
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
