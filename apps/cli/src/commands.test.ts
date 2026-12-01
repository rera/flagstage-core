import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import type { Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import { account, membership, site, snapshot, user } from "@flagstage/db";
import { loadConfig } from "@flagstage/config";
import type { BlobStore, StoredObject } from "@flagstage/storage";

import {
  addMember,
  addOrgAdmin,
  backupPlan,
  createNamedAccount,
  exportSiteArchive,
  importAccountSite,
  importRunSettings,
  parseCommand,
  passwordResetAllowed,
  resetPassword
} from "./commands";

async function applyMigrations(client: PGlite) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0016_user_profile.sql"
  ]) {
    const sqlText = readFileSync(join(root, file), "utf8");
    for (const statement of sqlText.split("--> statement-breakpoint")) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
}

function memoryStore(): BlobStore {
  const files = new Map<string, StoredObject>();
  return {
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

describe("flagstage commands", () => {
  it("parses a Contentful import and dry run", () => {
    expect(
      parseCommand([
        "import",
        "https://www.example.com",
        "--account",
        "acme",
        "--source",
        "contentful",
        "--config",
        "acme.json",
        "--site",
        "site-1"
      ])
    ).toEqual({
      kind: "import",
      url: "https://www.example.com",
      account: "acme",
      name: undefined,
      source: "contentful",
      configFile: "acme.json",
      site: "site-1"
    });
    expect(
      parseCommand([
        "contentful",
        "dry-run",
        "--url",
        "https://www.example.com",
        "--config",
        "acme.json"
      ])
    ).toEqual({
      kind: "contentful-dry-run",
      url: "https://www.example.com",
      configFile: "acme.json"
    });
    expect(() => parseCommand(["contentful", "dry-run", "--config", "acme.json"])).toThrow(
      /flagstage contentful dry-run/
    );
  });

  it("parses the import cap and render flags", () => {
    const base = ["import", "https://example.com", "--account", "parks"];
    expect(
      parseCommand([...base, "--max-pages", "25000", "--max-assets", "90000", "--render", "http"])
    ).toMatchObject({ kind: "import", maxPages: 25_000, maxAssets: 90_000, render: "http" });
    expect(parseCommand([...base, "--render", "Browser"])).toMatchObject({ render: "browser" });
    const none = parseCommand(base);
    expect(none).toMatchObject({ kind: "import" });
    expect(none).not.toHaveProperty("maxPages", expect.anything());
    expect(parseCommand([...base, "--max-pages", "1000000"])).toMatchObject({
      maxPages: 1_000_000
    });
    expect(parseCommand([...base, "--max-assets", "10000000"])).toMatchObject({
      maxAssets: 10_000_000
    });
  });

  it("refuses cap flags outside the bounds and an unknown render mode", () => {
    const base = ["import", "https://example.com", "--account", "parks"];
    for (const value of ["0", "-1", "1.5", "ten", "1e3", "1000001", ""]) {
      expect(() => parseCommand([...base, "--max-pages", value])).toThrow(
        /--max-pages must be a whole number from 1 to 1,000,000/
      );
    }
    expect(() => parseCommand([...base, "--max-assets", "10000001"])).toThrow(
      /--max-assets must be a whole number from 1 to 10,000,000/
    );
    expect(() => parseCommand([...base, "--max-pages"])).toThrow(/--max-pages needs a number/);
    expect(() => parseCommand([...base, "--render", "chrome"])).toThrow(/--render must be one of/);
    expect(() => parseCommand([...base, "--render"])).toThrow(/--render needs/);
  });

  it("puts a flag ahead of its environment variable, and both ahead of the stored caps", () => {
    const env = {
      DATABASE_URL: "postgres://flagstage:flagstage@localhost:5432/flagstage",
      BETTER_AUTH_SECRET: "local-dev-secret-that-is-long-enough",
      APP_URL: "http://127.0.0.1:3000"
    };
    const bare = loadConfig(env);
    expect(importRunSettings({}, bare).capOverrides).toEqual({});
    expect(importRunSettings({}, bare).hostIntervalMs).toBe(200);
    expect(
      importRunSettings({}, loadConfig({ ...env, IMPORT_HOST_INTERVAL_MS: "0" })).hostIntervalMs
    ).toBe(0);
    expect(importRunSettings({}, bare).render).toMatchObject({
      mode: "browser",
      concurrency: 4,
      idleTimeoutMs: 10_000,
      noSandbox: false
    });

    const configured = loadConfig({
      ...env,
      IMPORT_MAX_PAGES: "30000",
      IMPORT_MAX_ASSETS: "90000",
      IMPORT_RENDER: "http"
    });
    expect(importRunSettings({}, configured)).toMatchObject({
      capOverrides: { maxPages: 30_000, maxAssets: 90_000 },
      render: { mode: "http" }
    });
    expect(importRunSettings({ maxPages: 40_000, render: "browser" }, configured)).toMatchObject({
      capOverrides: { maxPages: 40_000, maxAssets: 90_000 },
      render: { mode: "browser" }
    });
  });

  it("parses admin, account, and import", () => {
    expect(parseCommand(["admin", "add", "--email", "ops@example.com", "--name", "Ops"])).toEqual({
      kind: "admin-add",
      email: "ops@example.com",
      name: "Ops"
    });
    expect(parseCommand(["account", "create", "Parks"])).toEqual({
      kind: "account-create",
      name: "Parks"
    });
    expect(
      parseCommand(["import", "https://example.com", "--account", "parks", "--name", "Parks site"])
    ).toEqual({
      kind: "import",
      url: "https://example.com",
      account: "parks",
      name: "Parks site"
    });
    expect(
      parseCommand(["member", "add", "--email", "ed@example.com", "--account", "parks"])
    ).toMatchObject({ kind: "member-add", email: "ed@example.com", role: "account_admin" });
    expect(
      parseCommand([
        "member",
        "add",
        "--email",
        "mia@example.com",
        "--account",
        "parks",
        "--role",
        "member"
      ])
    ).toMatchObject({ kind: "member-add", email: "mia@example.com", role: "member" });
    expect(parseCommand(["site", "export", "demo", "--out", "demo.tgz"])).toEqual({
      kind: "site-export",
      site: "demo",
      out: "demo.tgz"
    });
    expect(passwordResetAllowed({ NODE_ENV: "development" })).toBe(true);
    expect(passwordResetAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(passwordResetAllowed({ NODE_ENV: "production", FLAGSTAGE_BREAK_GLASS: "1" })).toBe(true);
  });

  it("adds an admin and creates an account", async () => {
    const client = new PGlite();
    await applyMigrations(client);
    const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
    const created = await addOrgAdmin(db, {
      email: "Ops@Example.com",
      name: "Ops",
      password: "local-test-password"
    });
    expect(created.created).toBe(true);
    if (created.created) expect(created.password).toBe("local-test-password");
    const again = await addOrgAdmin(db, { email: "ops@example.com" });
    expect(again.created).toBe(false);
    const people = await db.select().from(user).where(eq(user.email, "ops@example.com"));
    expect(people).toHaveLength(1);
    expect(people[0]?.org_role).toBe("admin");
    const row = await createNamedAccount(db, "Parks");
    expect(row.slug).toBe("parks");
    const accounts = await db.select().from(account);
    expect(accounts).toHaveLength(1);
    await expect(
      importAccountSite({
        db,
        store: memoryStore(),
        accountSlug: "missing",
        url: "https://example.com",
        appOrigin: "http://localhost:3000",
        caps: { maxDepth: 1 }
      })
    ).rejects.toThrow(/No account/);
    await client.close();
  });

  it("adds a member, resets a local password, and exports the published snapshot", async () => {
    const client = new PGlite();
    await applyMigrations(client);
    const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
    const created = await createNamedAccount(db, "Parks");
    const added = await addMember(db, {
      email: "Ed@Example.com",
      accountSlug: "parks",
      role: "account_admin",
      name: "Ed"
    });
    expect(added.created).toBe(true);
    const again = await addMember(db, {
      email: "ed@example.com",
      accountSlug: "parks",
      role: "account_admin"
    });
    expect(again.created).toBe(false);
    const grants = await db.select().from(membership);
    expect(grants).toHaveLength(1);
    expect(grants[0]?.role).toBe("account_admin");
    expect(grants[0]?.source).toBe("manual");

    const reset = await resetPassword(db, {
      email: "ed@example.com",
      password: "new-password-value"
    });
    expect(reset.password).toBe("new-password-value");
    await expect(
      resetPassword(db, { email: "ed@example.com", password: "password1234" })
    ).rejects.toThrow("password policy (common)");

    const store = memoryStore();
    const siteId = "site-1";
    await db.insert(site).values({
      id: siteId,
      accountId: created.id,
      name: "Parks",
      slug: "parks-site",
      status: "live"
    });
    await db.insert(snapshot).values({
      id: "snap-1",
      siteId,
      kind: "publish",
      storagePrefix: "snapshots/site-1/snap-1/",
      fileCount: 1,
      bytes: 10
    });
    await db.update(site).set({ currentSnapshotId: "snap-1" }).where(eq(site.id, siteId));
    await store.put(
      "snapshots/site-1/snap-1/index.html",
      new TextEncoder().encode("<p>hi</p>"),
      "text/html"
    );
    const exported = await exportSiteArchive({ db, store, siteRef: "parks-site" });
    const text = gunzipSync(exported.body).toString("utf8");
    expect(text).toContain("content.json");
    expect(text).toContain("index.html");
    expect(text).toContain("<p>hi</p>");
    expect(text).toContain("parks-site");
    await expect(exportSiteArchive({ db, store, siteRef: "missing" })).rejects.toThrow(/No site/);
    expect(backupPlan({ storage: "s3", bucket: "sites" })).toContain("pg_dump");
    expect(backupPlan({ storage: "s3", bucket: "sites" })).toContain("s3://sites");
    await client.close();
  });
});
