import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { user } from "@flagstage/db";

import {
  AVATAR_MAX_BYTES,
  profileNames,
  readAvatar,
  removeAvatar,
  setAvatar,
  sniffAvatar,
  splitName,
  updateProfileNames,
  type AvatarStore
} from "./profile";
import { testDatabase } from "./test-database";

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()?.();
});

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const svg = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>'
);

function memoryStore() {
  const files = new Map<string, { body: Uint8Array; contentType: string }>();
  const store: AvatarStore = {
    async put(key, body, contentType) {
      files.set(key, { body, contentType: contentType ?? "application/octet-stream" });
    },
    async get(key) {
      return files.get(key) ?? null;
    },
    async delete(key) {
      files.delete(key);
    }
  };
  return { store, files };
}

async function setup() {
  const { db, close } = await testDatabase();
  closers.push(close);
  const ids = [randomUUID(), randomUUID()];
  for (const [index, id] of ids.entries()) {
    await db.insert(user).values({ id, name: `Person ${index}`, email: `p${index}@example.com` });
  }
  return { db, a: ids[0] as string, b: ids[1] as string };
}

describe("names", () => {
  it("splits an old single name and prefers the columns when set", () => {
    expect(splitName("  Mary  Ann   Smith ")).toEqual({ firstName: "Mary", lastName: "Ann Smith" });
    expect(profileNames({ name: "Ada Chen", firstName: null, lastName: null })).toEqual({
      firstName: "Ada",
      lastName: "Chen"
    });
    expect(profileNames({ name: "Ada Chen", firstName: "Ada", lastName: "" })).toEqual({
      firstName: "Ada",
      lastName: ""
    });
  });

  it("saves both parts and the display name for that person only", async () => {
    const { db, a, b } = await setup();
    expect(await updateProfileNames(db, a, { firstName: " Ada ", lastName: " Chen " })).toBe("ok");
    const [first] = await db.select().from(user).where(eq(user.id, a));
    expect(first).toMatchObject({ firstName: "Ada", lastName: "Chen", name: "Ada Chen" });
    const [other] = await db.select().from(user).where(eq(user.id, b));
    expect(other).toMatchObject({ name: "Person 1", firstName: null });
  });

  it("needs a first name and stops overlong ones", async () => {
    const { db, a } = await setup();
    expect(await updateProfileNames(db, a, { firstName: "  ", lastName: "Chen" })).toBe(
      "first-name-required"
    );
    expect(await updateProfileNames(db, a, { firstName: "x".repeat(81), lastName: "" })).toBe(
      "too-long"
    );
    const [row] = await db.select().from(user).where(eq(user.id, a));
    expect(row?.name).toBe("Person 0");
  });
});

describe("avatars", () => {
  it("knows images by their bytes and refuses SVG", () => {
    expect(sniffAvatar(png)?.contentType).toBe("image/png");
    expect(sniffAvatar(jpeg)?.contentType).toBe("image/jpeg");
    expect(sniffAvatar(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))?.contentType).toBe(
      "image/gif"
    );
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
    expect(sniffAvatar(webp)?.contentType).toBe("image/webp");
    expect(sniffAvatar(svg)).toBeNull();
  });

  it("has no avatar until one is uploaded, then serves it back", async () => {
    const { db, a } = await setup();
    const { store, files } = memoryStore();
    expect(await readAvatar(db, store, a)).toBeNull();
    expect(await setAvatar(db, store, { userId: a, bytes: png })).toBe("ok");
    expect([...files.keys()][0]).toMatch(new RegExp(`^avatars/${a}/[0-9a-f]{16}\\.png$`));
    const found = await readAvatar(db, store, a);
    expect(found?.contentType).toBe("image/png");
    expect(found?.body).toEqual(png);
  });

  it("refuses SVG, an unknown type, an empty file, and a large one without changing anything", async () => {
    const { db, a } = await setup();
    const { store, files } = memoryStore();
    expect(await setAvatar(db, store, { userId: a, bytes: svg })).toBe("unsupported");
    expect(
      await setAvatar(db, store, { userId: a, bytes: new TextEncoder().encode("hello") })
    ).toBe("unsupported");
    expect(await setAvatar(db, store, { userId: a, bytes: new Uint8Array() })).toBe("empty");
    const big = new Uint8Array(AVATAR_MAX_BYTES + 1);
    big.set(png);
    expect(await setAvatar(db, store, { userId: a, bytes: big })).toBe("too-large");
    expect(files.size).toBe(0);
    expect(await readAvatar(db, store, a)).toBeNull();
  });

  it("replaces and removes the stored file", async () => {
    const { db, a } = await setup();
    const { store, files } = memoryStore();
    await setAvatar(db, store, { userId: a, bytes: png });
    await setAvatar(db, store, { userId: a, bytes: jpeg });
    expect([...files.keys()]).toHaveLength(1);
    expect((await readAvatar(db, store, a))?.contentType).toBe("image/jpeg");
    await removeAvatar(db, store, a);
    expect(files.size).toBe(0);
    expect(await readAvatar(db, store, a)).toBeNull();
  });

  it("never reads a file that is not under the person's own folder", async () => {
    const { db, a, b } = await setup();
    const { store } = memoryStore();
    await setAvatar(db, store, { userId: b, bytes: png });
    const [other] = await db.select().from(user).where(eq(user.id, b));
    await db.update(user).set({ avatarKey: other?.avatarKey }).where(eq(user.id, a));
    expect(await readAvatar(db, store, a)).toBeNull();
    expect(await readAvatar(db, store, b)).not.toBeNull();
  });
});
