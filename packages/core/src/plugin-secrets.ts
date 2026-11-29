import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { Database } from "@flagstage/db";
import { pluginSecret } from "@flagstage/db";

const VERSION = "v1";
const NAME = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * The key that encrypts plugin secrets. `PLUGIN_SECRETS_KEY` is 32 bytes in
 * base64. Without it a key is derived from the auth secret.
 */
export function pluginSecretsKey(env: {
  PLUGIN_SECRETS_KEY?: string;
  BETTER_AUTH_SECRET: string;
}): Buffer {
  if (env.PLUGIN_SECRETS_KEY) {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(env.PLUGIN_SECRETS_KEY)) {
      throw new Error("PLUGIN_SECRETS_KEY must be 32 bytes, base64 encoded.");
    }
    const key = Buffer.from(env.PLUGIN_SECRETS_KEY, "base64");
    if (key.length !== 32 || key.toString("base64") !== env.PLUGIN_SECRETS_KEY) {
      throw new Error("PLUGIN_SECRETS_KEY must be 32 bytes, base64 encoded.");
    }
    return key;
  }
  return Buffer.from(hkdfSync("sha256", env.BETTER_AUTH_SECRET, "flagstage", "plugin-secrets", 32));
}

function slot(siteId: string, pluginId: string, name: string): Buffer {
  return Buffer.from(`${siteId}\0${pluginId}\0${name}`);
}

/** AES-256-GCM. The site, plugin, and name are authenticated, so a copied row will not decrypt elsewhere. */
export function encryptSecret(
  value: string,
  key: Buffer,
  where: { siteId: string; pluginId: string; name: string }
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(slot(where.siteId, where.pluginId, where.name));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    VERSION,
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    data.toString("base64")
  ].join(".");
}

export function decryptSecret(
  stored: string,
  key: Buffer,
  where: { siteId: string; pluginId: string; name: string }
): string | undefined {
  const [version, iv, tag, data] = stored.split(".");
  if (version !== VERSION || !iv || !tag || data === undefined) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAAD(slot(where.siteId, where.pluginId, where.name));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString(
      "utf8"
    );
  } catch {
    return undefined;
  }
}

export async function setPluginSecret(
  db: Database,
  key: Buffer,
  input: { siteId: string; pluginId: string; name: string; value: string; userId?: string }
): Promise<void> {
  if (!NAME.test(input.name))
    throw new Error("Secret names are lowercase letters, digits, and underscores.");
  if (input.value === "") throw new Error("A secret cannot be empty. Clear it instead.");
  const ciphertext = encryptSecret(input.value, key, input);
  await db
    .insert(pluginSecret)
    .values({
      siteId: input.siteId,
      pluginId: input.pluginId,
      name: input.name,
      ciphertext,
      updatedBy: input.userId
    })
    .onConflictDoUpdate({
      target: [pluginSecret.siteId, pluginSecret.pluginId, pluginSecret.name],
      set: { ciphertext, updatedBy: input.userId, updatedAt: new Date() }
    });
}

export async function clearPluginSecret(
  db: Database,
  input: { siteId: string; pluginId: string; name: string }
): Promise<void> {
  await db
    .delete(pluginSecret)
    .where(
      and(
        eq(pluginSecret.siteId, input.siteId),
        eq(pluginSecret.pluginId, input.pluginId),
        eq(pluginSecret.name, input.name)
      )
    );
}

/** Which secrets are set, by name. The admin page shows this. It never returns a value. */
export async function pluginSecretNames(
  db: Database,
  siteId: string,
  pluginId: string
): Promise<string[]> {
  const rows = await db
    .select({ name: pluginSecret.name })
    .from(pluginSecret)
    .where(and(eq(pluginSecret.siteId, siteId), eq(pluginSecret.pluginId, pluginId)));
  return rows.map((row) => row.name).sort();
}

export async function readPluginSecret(
  db: Database,
  key: Buffer,
  where: { siteId: string; pluginId: string; name: string }
): Promise<string | undefined> {
  const rows = await db
    .select()
    .from(pluginSecret)
    .where(
      and(
        eq(pluginSecret.siteId, where.siteId),
        eq(pluginSecret.pluginId, where.pluginId),
        eq(pluginSecret.name, where.name)
      )
    )
    .limit(1);
  const row = rows[0];
  return row ? decryptSecret(row.ciphertext, key, where) : undefined;
}

/** Looks a secret up for one site. Plugin routes use it on the server. */
export function pluginSecretResolver(db: Database, key: Buffer) {
  return (siteId: string, pluginId: string, name: string) =>
    readPluginSecret(db, key, { siteId, pluginId, name });
}
