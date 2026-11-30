import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";

import { user, type Database } from "@flagstage/db";

export const AVATAR_MAX_BYTES = 512 * 1024;
export const NAME_MAX_LENGTH = 80;

/** The slice of a blob store an avatar needs. `BlobStore` satisfies it. */
export type AvatarStore = {
  put(key: string, body: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
};

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function splitName(name: string): { firstName: string; lastName: string } {
  const words = clean(name).split(" ").filter(Boolean);
  return { firstName: words[0] ?? "", lastName: words.slice(1).join(" ") };
}

/** People created before the profile columns have only `name`. */
export function profileNames(row: {
  name: string;
  firstName: string | null;
  lastName: string | null;
}) {
  if (row.firstName === null && row.lastName === null) return splitName(row.name);
  return { firstName: row.firstName ?? "", lastName: row.lastName ?? "" };
}

export async function updateProfileNames(
  db: Database,
  userId: string,
  input: { firstName: string; lastName: string }
): Promise<"ok" | "first-name-required" | "too-long"> {
  const firstName = clean(input.firstName);
  const lastName = clean(input.lastName);
  if (!firstName) return "first-name-required";
  if (firstName.length > NAME_MAX_LENGTH || lastName.length > NAME_MAX_LENGTH) return "too-long";
  await db
    .update(user)
    .set({
      firstName,
      lastName,
      name: lastName ? `${firstName} ${lastName}` : firstName,
      updatedAt: new Date()
    })
    .where(eq(user.id, userId));
  return "ok";
}

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((byte, index) => bytes[offset + index] === byte);

/**
 * The type of an image from its first bytes, not from the name or type the
 * browser sent. SVG is not accepted: it can carry script.
 */
export function sniffAvatar(bytes: Uint8Array): { contentType: string; extension: string } | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { contentType: "image/png", extension: "png" };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { contentType: "image/jpeg", extension: "jpg" };
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]))
    return { contentType: "image/gif", extension: "gif" };
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { contentType: "image/webp", extension: "webp" };
  }
  return null;
}

export async function setAvatar(
  db: Database,
  store: AvatarStore,
  input: { userId: string; bytes: Uint8Array }
): Promise<"ok" | "empty" | "too-large" | "unsupported"> {
  if (input.bytes.byteLength === 0) return "empty";
  if (input.bytes.byteLength > AVATAR_MAX_BYTES) return "too-large";
  const kind = sniffAvatar(input.bytes);
  if (!kind) return "unsupported";
  const hash = createHash("sha256").update(input.bytes).digest("hex").slice(0, 16);
  const key = `avatars/${input.userId}/${hash}.${kind.extension}`;
  const previous = await db
    .select({ key: user.avatarKey })
    .from(user)
    .where(eq(user.id, input.userId))
    .limit(1);
  await store.put(key, input.bytes, kind.contentType);
  await db
    .update(user)
    .set({ avatarKey: key, updatedAt: new Date() })
    .where(eq(user.id, input.userId));
  const old = previous[0]?.key;
  if (old && old !== key) await store.delete(old).catch(() => undefined);
  return "ok";
}

export async function removeAvatar(db: Database, store: AvatarStore, userId: string) {
  const rows = await db
    .select({ key: user.avatarKey })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  await db.update(user).set({ avatarKey: null, updatedAt: new Date() }).where(eq(user.id, userId));
  const key = rows[0]?.key;
  if (key) await store.delete(key).catch(() => undefined);
}

/** The uploaded avatar of this person, or null for the initials avatar. */
export async function readAvatar(db: Database, store: AvatarStore, userId: string) {
  const rows = await db
    .select({ key: user.avatarKey })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  const key = rows[0]?.key;
  if (!key || !key.startsWith(`avatars/${userId}/`)) return null;
  const stored = await store.get(key);
  const kind = stored ? sniffAvatar(stored.body) : null;
  if (!stored || !kind) return null;
  return { body: stored.body, contentType: kind.contentType };
}

/** A short value that changes when the avatar does, for cache busting. */
export function avatarVersion(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1).replace(/\.[a-z]+$/, "");
}
