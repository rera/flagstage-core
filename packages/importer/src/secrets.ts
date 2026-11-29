import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Secrets that ride on an import run (a Contentful access token) are sealed
 * with AES-256-GCM before they are stored on the import row, and removed from
 * the row when the run ends. The key is derived from `BETTER_AUTH_SECRET`, so
 * a database dump alone does not reveal them.
 *
 * Sealed form: `v1.<iv>.<tag>.<ciphertext>`, each part base64url.
 */

const PREFIX = "v1";
const INFO = "flagstage import-run secrets v1";

function key(secret: string): Buffer {
  if (secret.length < 16) throw new Error("The server secret is too short to seal import secrets.");
  return Buffer.from(hkdfSync("sha256", secret, "flagstage", INFO, 32));
}

export function sealSecret(plain: string, serverSecret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(serverSecret), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv, tag, body]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

export function openSecret(sealed: string, serverSecret: string): string {
  const [prefix, iv, tag, body] = sealed.split(".");
  if (prefix !== PREFIX || !iv || !tag || !body)
    throw new Error("The stored secret is not readable.");
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(serverSecret),
      Buffer.from(iv, "base64url")
    );
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(body, "base64url")),
      decipher.final()
    ]).toString("utf8");
  } catch {
    throw new Error("The stored secret could not be opened with this server's key.");
  }
}

export function isSealed(value: unknown): value is string {
  return (
    typeof value === "string" && value.startsWith(`${PREFIX}.`) && value.split(".").length === 4
  );
}
