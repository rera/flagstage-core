import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, importRun, site, type Database } from "@flagstage/db";
import * as schema from "@flagstage/db";
import {
  CountingBlobStore,
  MemoryBlobStore,
  commitSourceTree,
  type BlobStore
} from "@flagstage/storage";

import { materializeOutput, reviewStoredPublish } from "./materialize";
import { notePublishChecks } from "./publish";

const text = new TextEncoder();
const SITE = "site";

const HEADER = '<header><nav><a href="/">Home</a><a href="/about">About</a></nav></header>';
const INCLUDE = '<!--#include virtual="/_inc/header.html" -->';

const DRIFT = JSON.stringify({
  version: 1,
  includes: [
    {
      virtual: "/_inc/header.html",
      sha256: "",
      placementSha256: "",
      placements: [
        { page: "index.html" },
        { page: "about/index.html" },
        { page: "docs/index.html" }
      ]
    }
  ]
});

function page(title: string, body = "", head = INCLUDE): string {
  return `<html><body>${head}<main><h1>${title}</h1><p>${body}</p></main></body></html>`;
}

function site0(pages: number): Record<string, string> {
  const files: Record<string, string> = {
    "_inc/header.html": HEADER,
    ".flagstage/drift.json": DRIFT,
    "index.html": page("Home", "Welcome home."),
    "about/index.html": page("About", "About this place."),
    "docs/index.html": page("Docs", "Read the docs.")
  };
  for (let index = 0; index < pages; index += 1) {
    files[`p/${index}/index.html`] = page(`Page ${index}`, `Body of page ${index}.`);
    files[`assets/a-${index}.png`] = `png ${index}`;
  }
  return files;
}

async function snapshotOf(
  store: BlobStore,
  id: string,
  files: Record<string, string>
): Promise<string> {
  const storagePrefix = `snapshots/${SITE}/${id}/`;
  await commitSourceTree(store, {
    siteId: SITE,
    storagePrefix,
    parent: null,
    files: new Map(Object.entries(files).map(([path, body]) => [path, text.encode(body)]))
  });
  await materializeOutput({ store, siteId: SITE, storagePrefix });
  return storagePrefix;
}

describe("reviewing a publish", () => {
  it("reads only what changed, however big the site is", async () => {
    const reads: number[] = [];
    for (const pages of [10, 60]) {
      const store = new CountingBlobStore(new MemoryBlobStore());
      const before = await snapshotOf(store, "a", site0(pages));
      const after = await snapshotOf(store, "b", {
        ...site0(pages),
        "p/3/index.html": page("Page 3", "Body of page three, reworded.")
      });
      store.reset();
      const checks = await reviewStoredPublish({
        store,
        storagePrefix: after,
        previousStoragePrefix: before,
        mode: "later"
      });
      expect(checks.blocked).toBe(false);
      expect(checks.driftScope).toEqual(["p/3/index.html"]);
      expect(store.counts.list).toBe(0);
      reads.push(store.counts.get);
    }
    expect(reads[1]).toBe(reads[0]);
    expect(reads[0]).toBeLessThan(20);
  });

  it("reports a page that lost a large block of text, and only that page", async () => {
    const store = new MemoryBlobStore();
    const long = "The north gate closes at dusk after the last tram has gone by.".repeat(2);
    const before = await snapshotOf(store, "a", {
      ...site0(5),
      "p/1/index.html": page("Page 1", long)
    });
    const after = await snapshotOf(store, "b", {
      ...site0(5),
      "p/1/index.html": page("Page 1", "")
    });
    const checks = await reviewStoredPublish({
      store,
      storagePrefix: after,
      previousStoragePrefix: before,
      mode: "later"
    });
    expect(checks.missing.map((item) => item.page)).toEqual(["p/1/index.html"]);
    expect(checks.missing[0]?.kind).toBe("text");
  });

  it("flags a page whose include line was replaced by the same markup, though its output did not change", async () => {
    const store = new MemoryBlobStore();
    const before = await snapshotOf(store, "a", site0(3));
    const after = await snapshotOf(store, "b", {
      ...site0(3),
      "about/index.html": page("About", "About this place.", HEADER)
    });
    const checks = await reviewStoredPublish({
      store,
      storagePrefix: after,
      previousStoragePrefix: before,
      mode: "later"
    });
    expect(checks.drift).toEqual([
      { page: "about/index.html", block: "header", snippet: "inlined unchanged" }
    ]);
    expect(checks.driftScope).toContain("about/index.html");
  });

  it("does not look at drift on pages that did not change", async () => {
    const store = new MemoryBlobStore();
    const drifted = {
      ...site0(3),
      "docs/index.html": page("Docs", "Read the docs.", HEADER)
    };
    const before = await snapshotOf(store, "a", drifted);
    const after = await snapshotOf(store, "b", {
      ...drifted,
      "p/0/index.html": page("Page 0", "Reworded body of page zero.")
    });
    const scoped = await reviewStoredPublish({
      store,
      storagePrefix: after,
      previousStoragePrefix: before,
      mode: "later"
    });
    expect(scoped.drift).toEqual([]);
    expect(scoped.driftScope).toEqual(["p/0/index.html"]);
    const whole = await reviewStoredPublish({ store, storagePrefix: after, mode: "later" });
    expect(whole.drift.map((item) => item.page)).toEqual(["docs/index.html"]);
    expect(whole.driftScope).toBeUndefined();
  });

  it("reviews the whole site for an import, from the baseline", async () => {
    const store = new MemoryBlobStore();
    const prefix = await snapshotOf(store, "a", {
      ...site0(2),
      ".flagstage/baseline.json": JSON.stringify({
        version: 1,
        pages: [
          {
            path: "gone/index.html",
            text: ["This page used to be here."],
            links: [],
            images: [],
            sha256: "x"
          }
        ],
        covered: []
      })
    });
    const checks = await reviewStoredPublish({ store, storagePrefix: prefix, mode: "import" });
    expect(checks.blocked).toBe(true);
    expect(checks.missing).toEqual([
      { page: "gone/index.html", kind: "page", detail: "missing page" }
    ]);
  });

  it("uses covered.json, not the baseline, to know which pages the import replaced", async () => {
    const store = new MemoryBlobStore();
    const before = await snapshotOf(store, "a", {
      ...site0(2),
      "news/index.html": page(
        "News",
        "Old listing text that is long enough to count as lost.".repeat(2)
      )
    });
    const files = site0(2);
    const after = await snapshotOf(store, "b", {
      ...files,
      ".flagstage/covered.json": JSON.stringify({ paths: ["news/index.html"] })
    });
    const checks = await reviewStoredPublish({
      store,
      storagePrefix: after,
      previousStoragePrefix: before,
      mode: "later"
    });
    expect(checks.missing).toEqual([]);
  });

  it("does not read the baseline when covered.json is there", async () => {
    const read: number[] = [];
    for (const crawled of [1, 2000]) {
      const store = new CountingBlobStore(new MemoryBlobStore());
      const files = {
        ...site0(3),
        ".flagstage/covered.json": JSON.stringify({ paths: [] }),
        ".flagstage/baseline.json": JSON.stringify({
          version: 1,
          pages: Array.from({ length: crawled }, (_, index) => ({
            path: `p/${index}/index.html`,
            text: [`Body of page ${index}, as it was crawled from the old site.`],
            links: [],
            images: [],
            sha256: "x"
          })),
          covered: []
        })
      };
      const before = await snapshotOf(store, "a", files);
      const after = await snapshotOf(store, "b", {
        ...files,
        "p/1/index.html": page("Page 1", "Reworded body of page one.")
      });
      store.reset();
      await reviewStoredPublish({
        store,
        storagePrefix: after,
        previousStoragePrefix: before,
        mode: "later"
      });
      read.push(store.counts.bytesRead);
    }
    // The source manifest lists the baseline's size, so only that number grows.
    expect((read[1] ?? 0) - (read[0] ?? 0)).toBeLessThan(100);
  });
});

async function database() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0014_import_run_task.sql",
    "0001_auth_plugins.sql",
    "0002_email_password.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0006_edit_settings.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
  return { client, db: drizzle(client, { schema }) as unknown as Database };
}

describe("noting publish checks", () => {
  async function seeded(db: Database, publishChecks: unknown) {
    const accountId = randomUUID();
    const siteId = randomUUID();
    await db.insert(account).values({ id: accountId, name: "Team", slug: "team" });
    await db
      .insert(site)
      .values({ id: siteId, accountId, name: "Docs", slug: "docs", status: "live" });
    await db.insert(importRun).values({
      id: randomUUID(),
      siteId,
      sourceUrl: "https://example.test",
      status: "preview",
      fidelityReport: { forms: [], publishChecks }
    });
    return siteId;
  }

  async function reported(db: Database, siteId: string) {
    const rows = await db.select().from(importRun).where(eq(importRun.siteId, siteId));
    return (rows[0]?.fidelityReport as { publishChecks?: unknown[] }).publishChecks;
  }

  const earlier = [
    { page: "a/index.html", kind: "drift", detail: "header drifted. - a" },
    { page: "b/index.html", kind: "drift", detail: "header drifted. - b" },
    { page: "b/index.html", kind: "text", detail: 'missing text "gone"' }
  ];

  it("keeps drift reported for pages the publish did not check", async () => {
    const { db, client } = await database();
    try {
      const siteId = await seeded(db, earlier);
      await notePublishChecks(db, siteId, {
        blocked: false,
        drift: [],
        driftScope: ["a/index.html"],
        missing: [],
        ms: 0
      });
      expect(await reported(db, siteId)).toEqual([
        { page: "b/index.html", kind: "drift", detail: "header drifted. - b" }
      ]);
    } finally {
      await client.close();
    }
  });

  it("replaces drift on the pages it did check, and clears the report when nothing is left", async () => {
    const { db, client } = await database();
    try {
      const siteId = await seeded(db, earlier);
      await notePublishChecks(db, siteId, {
        blocked: false,
        drift: [{ page: "a/index.html", block: "footer", snippet: "include line removed" }],
        driftScope: ["a/index.html", "b/index.html"],
        missing: [],
        ms: 0
      });
      expect(await reported(db, siteId)).toEqual([
        { page: "a/index.html", kind: "drift", detail: "footer drifted. include line removed" }
      ]);
      await notePublishChecks(db, siteId, {
        blocked: false,
        drift: [],
        driftScope: ["a/index.html"],
        missing: [],
        ms: 0
      });
      expect(await reported(db, siteId)).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("treats a publish that checked every page as the whole report", async () => {
    const { db, client } = await database();
    try {
      const siteId = await seeded(db, earlier);
      await notePublishChecks(db, siteId, { blocked: false, drift: [], missing: [], ms: 0 });
      expect(await reported(db, siteId)).toBeUndefined();
    } finally {
      await client.close();
    }
  });
});
