import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, site, snapshot, user, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import {
  commitSourceTree,
  readOutputFile,
  readOutputManifest,
  readSourceFiles,
  snapshotPrefix,
  type BlobStore,
  type StoredObject
} from "@flagstage/storage";

import { postMessage } from "./index";
import type { AgentRunner } from "./subprocess";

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

async function applyMigrations(client: PGlite) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0006_edit_settings.sql",
    "0009_site_roles_skills.sql",
    "0013_user_profile.sql"
  ]) {
    const sqlText = readFileSync(join(root, file), "utf8");
    for (const statement of sqlText.split("--> statement-breakpoint")) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
}

const ENC = new TextEncoder();
const DEC = new TextDecoder();

const page = (title: string, extra = "") =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1>${extra}</body></html>`;

const redirectsOn = (settings: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, plugins: { redirects: { enabled: true, settings } } });

function moving(from: string, to: string): AgentRunner {
  return {
    name: "subprocess",
    async edit(files) {
      const body = files.get(from);
      if (!body) return { changed: false, files };
      const next = new Map(files);
      next.delete(from);
      next.set(to, body);
      return { changed: true, files: next };
    }
  };
}

async function seed(client: PGlite, files: Record<string, string>) {
  await applyMigrations(client);
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  const store = memoryStore();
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
    id: "site-1",
    accountId: "acct-1",
    name: "Fixture",
    slug: "fixture",
    status: "live"
  });
  const id = "snap-live";
  await db.insert(snapshot).values({
    id,
    siteId: "site-1",
    kind: "import",
    storagePrefix: snapshotPrefix("site-1", id),
    fileCount: Object.keys(files).length,
    bytes: 100
  });
  await db.update(site).set({ currentSnapshotId: id }).where(eq(site.id, "site-1"));
  await commitSourceTree(store, {
    siteId: "site-1",
    storagePrefix: snapshotPrefix("site-1", id),
    parent: null,
    files: new Map(Object.entries(files).map(([path, text]) => [path, ENC.encode(text)]))
  });
  return { db, store };
}

async function draft(db: Database, store: BlobStore) {
  const sites = await db.select().from(site).where(eq(site.id, "site-1"));
  const snaps = await db
    .select()
    .from(snapshot)
    .where(eq(snapshot.id, sites[0]?.draftSnapshotId ?? ""));
  const prefix = snaps[0]?.storagePrefix ?? "";
  const source = await readSourceFiles(store, prefix);
  const manifest = await readOutputManifest(store, prefix);
  const output = async (path: string) => {
    if (!manifest) return null;
    const object = await readOutputFile(store, prefix, manifest, path);
    return object ? DEC.decode(object.body) : null;
  };
  return { source, output };
}

describe("a page moved in the editor", () => {
  it("publishes a 301 from the old address, versioned with the move", async () => {
    const client = new PGlite();
    try {
      const { db, store } = await seed(client, {
        "index.html": page("Home"),
        "about.html": page("About us", "<p>Who we are</p>"),
        ".flagstage/plugins.json": redirectsOn()
      });
      await postMessage({
        db,
        store,
        siteId: "site-1",
        userId: "user-1",
        body: "Change the slug of the about page to /about-us/",
        appOrigin: "https://app.example.com",
        runner: moving("about.html", "about-us/index.html")
      });
      const { source, output } = await draft(db, store);
      expect(source?.has("about.html")).toBe(false);
      expect(source?.has("about-us/index.html")).toBe(true);
      const config = JSON.parse(DEC.decode(source?.get(".flagstage/plugins.json")));
      expect(config.plugins.redirects.settings.rules).toEqual(["/about.html /about-us/"]);
      const edge = JSON.parse((await output("_flagstage/edge.json")) ?? "{}");
      expect(edge.rules).toEqual([
        { kind: "redirect", from: "/about.html", to: "/about-us/", keepQuery: true }
      ]);
      expect(await output("about-us/index.html")).toContain("Who we are");
    } finally {
      await client.close();
    }
  });

  it("does nothing when the plugin is off, or slugChanges is off", async () => {
    for (const config of [
      null,
      JSON.stringify({ version: 1, plugins: { redirects: { enabled: false } } }),
      redirectsOn({ slugChanges: false })
    ]) {
      const client = new PGlite();
      try {
        const { db, store } = await seed(client, {
          "index.html": page("Home"),
          "about.html": page("About us"),
          ...(config ? { ".flagstage/plugins.json": config } : {})
        });
        await postMessage({
          db,
          store,
          siteId: "site-1",
          userId: "user-1",
          body: "Move the about page",
          appOrigin: "https://app.example.com",
          runner: moving("about.html", "about-us/index.html")
        });
        const { source } = await draft(db, store);
        const text = source?.get(".flagstage/plugins.json");
        expect(text ? DEC.decode(text) : null).toBe(config);
      } finally {
        await client.close();
      }
    }
  });

  it("does not redirect a page that was deleted, or replaced by an unrelated one", async () => {
    const client = new PGlite();
    try {
      const { db, store } = await seed(client, {
        "index.html": page("Home"),
        "old.html": page("Old news"),
        ".flagstage/plugins.json": redirectsOn()
      });
      const runner: AgentRunner = {
        name: "subprocess",
        async edit(files) {
          const next = new Map(files);
          next.delete("old.html");
          next.set("fresh.html", ENC.encode(page("Something else")));
          return { changed: true, files: next };
        }
      };
      await postMessage({
        db,
        store,
        siteId: "site-1",
        userId: "user-1",
        body: "Swap the pages",
        appOrigin: "https://app.example.com",
        runner
      });
      const { source } = await draft(db, store);
      expect(DEC.decode(source?.get(".flagstage/plugins.json"))).toBe(redirectsOn());
    } finally {
      await client.close();
    }
  });
});
