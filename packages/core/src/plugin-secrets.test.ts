import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, pluginSecret, site, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";

import {
  clearPluginSecret,
  decryptSecret,
  encryptSecret,
  pluginSecretNames,
  pluginSecretResolver,
  pluginSecretsKey,
  readPluginSecret,
  setPluginSecret
} from "./plugin-secrets";

async function database() {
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
    "0011_plugin_secret.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) await client.exec(statement.trim());
    }
  }
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  await db.insert(account).values({ id: "acct", name: "Acct", slug: "acct" });
  for (const id of ["site-a", "site-b"]) {
    await db.insert(site).values({
      id: id,
      accountId: "acct",
      name: id,
      slug: id,
      sourceUrl: "https://example.test"
    });
  }
  return { db, client };
}

const key = pluginSecretsKey({ BETTER_AUTH_SECRET: "x".repeat(40) });
const where = { siteId: "site-a", pluginId: "search", name: "admin_key" };

describe("plugin secret encryption", () => {
  it("round trips, and never stores the value as it is", () => {
    const stored = encryptSecret("sk-live-123", key, where);
    expect(stored.startsWith("v1.")).toBe(true);
    expect(stored).not.toContain("sk-live-123");
    expect(decryptSecret(stored, key, where)).toBe("sk-live-123");
  });

  it("uses a new nonce each time", () => {
    expect(encryptSecret("same", key, where)).not.toBe(encryptSecret("same", key, where));
  });

  it("will not decrypt for another site, plugin, name, or key, or after tampering", () => {
    const stored = encryptSecret("v", key, where);
    expect(decryptSecret(stored, key, { ...where, siteId: "site-b" })).toBeUndefined();
    expect(decryptSecret(stored, key, { ...where, pluginId: "other" })).toBeUndefined();
    expect(decryptSecret(stored, key, { ...where, name: "other" })).toBeUndefined();
    const other = pluginSecretsKey({ BETTER_AUTH_SECRET: "y".repeat(40) });
    expect(decryptSecret(stored, other, where)).toBeUndefined();
    const parts = stored.split(".");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(decryptSecret(parts.join("."), key, where)).toBeUndefined();
    expect(decryptSecret("garbage", key, where)).toBeUndefined();
  });

  it("takes a 32 byte PLUGIN_SECRETS_KEY, and refuses another length", () => {
    const explicit = Buffer.alloc(32, 7).toString("base64");
    expect(
      pluginSecretsKey({ PLUGIN_SECRETS_KEY: explicit, BETTER_AUTH_SECRET: "z".repeat(40) })
    ).toEqual(Buffer.alloc(32, 7));
    expect(() =>
      pluginSecretsKey({ PLUGIN_SECRETS_KEY: "c2hvcnQ=", BETTER_AUTH_SECRET: "z".repeat(40) })
    ).toThrow(/32 bytes/);
    expect(() =>
      pluginSecretsKey({
        PLUGIN_SECRETS_KEY: `${explicit.slice(0, -1)}!`,
        BETTER_AUTH_SECRET: "z".repeat(40)
      })
    ).toThrow(/base64/);
    expect(pluginSecretsKey({ BETTER_AUTH_SECRET: "z".repeat(40) })).toHaveLength(32);
  });
});

describe("plugin secret storage", () => {
  it("stores one value per site, plugin, and name, replaces it, and lists names only", async () => {
    const { db, client } = await database();
    try {
      await setPluginSecret(db, key, { ...where, value: "first", userId: "u1" });
      await setPluginSecret(db, key, { ...where, value: "second", userId: "u1" });
      await setPluginSecret(db, key, { ...where, siteId: "site-b", value: "b-key" });
      expect(await readPluginSecret(db, key, where)).toBe("second");
      expect(await readPluginSecret(db, key, { ...where, siteId: "site-b" })).toBe("b-key");
      expect(await pluginSecretNames(db, "site-a", "search")).toEqual(["admin_key"]);
      const rows = await db.select().from(pluginSecret);
      expect(rows).toHaveLength(2);
      expect(JSON.stringify(rows)).not.toMatch(/second|b-key/);
    } finally {
      await client.close();
    }
  });

  it("clears a secret and answers undefined for one that is not set", async () => {
    const { db, client } = await database();
    try {
      await setPluginSecret(db, key, { ...where, value: "v" });
      await clearPluginSecret(db, where);
      expect(await readPluginSecret(db, key, where)).toBeUndefined();
      expect(await pluginSecretNames(db, "site-a", "search")).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it("returns undefined when the stored value cannot be decrypted with the current key", async () => {
    const { db, client } = await database();
    try {
      await setPluginSecret(db, key, { ...where, value: "v" });
      const rotated = pluginSecretsKey({ BETTER_AUTH_SECRET: "rotated".repeat(8) });
      expect(await readPluginSecret(db, rotated, where)).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("rejects a bad name and an empty value", async () => {
    const { db, client } = await database();
    try {
      await expect(
        setPluginSecret(db, key, { ...where, name: "Admin Key", value: "v" })
      ).rejects.toThrow(/Secret names/);
      await expect(setPluginSecret(db, key, { ...where, value: "" })).rejects.toThrow(/empty/);
    } finally {
      await client.close();
    }
  });

  it("gives plugin routes a per-site resolver", async () => {
    const { db, client } = await database();
    try {
      await setPluginSecret(db, key, { ...where, value: "for-a" });
      const resolve = pluginSecretResolver(db, key);
      expect(await resolve("site-a", "search", "admin_key")).toBe("for-a");
      expect(await resolve("site-b", "search", "admin_key")).toBeUndefined();
    } finally {
      await client.close();
    }
  });
});
