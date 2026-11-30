import { randomUUID } from "node:crypto";

import { hashPassword, verifyPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { authAccount, session, user, verification, type Database } from "@flagstage/db";

import {
  RESET_TOKEN_TTL_MS,
  RESET_TOKENS_PER_USER,
  changePassword,
  createPasswordResetToken,
  passwordProblem,
  peekPasswordResetToken,
  resetPasswordWithToken
} from "./reset";
import { testDatabase } from "./test-database";

const OLD = "the-old-password-1";
const NEW = "a-brand-new-password";

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()?.();
});

async function setup() {
  const { db, close } = await testDatabase();
  closers.push(close);
  const people = [];
  for (const email of ["ada@example.com", "ben@example.com"]) {
    const id = randomUUID();
    await db.insert(user).values({ id, name: email, email });
    await db.insert(authAccount).values({
      id: randomUUID(),
      accountId: id,
      providerId: "credential",
      userId: id,
      password: await hashPassword(OLD)
    });
    people.push(id);
  }
  return { db, ada: people[0] as string, ben: people[1] as string };
}

async function signIn(db: Database, userId: string, token = randomUUID()) {
  const id = randomUUID();
  await db.insert(session).values({
    id,
    token,
    userId,
    expiresAt: new Date(Date.now() + 3600_000)
  });
  return id;
}

async function passwordOf(db: Database, userId: string) {
  const rows = await db.select().from(authAccount).where(eq(authAccount.userId, userId));
  return rows[0]?.password ?? "";
}

describe("password rules", () => {
  it("asks for 12 to 128 characters that are not the email", () => {
    expect(passwordProblem("short")).toBe("short");
    expect(passwordProblem("x".repeat(129))).toBe("long");
    expect(passwordProblem("Long-Enough-Email@example.com", "long-enough-email@example.com")).toBe(
      "same-as-email"
    );
    expect(passwordProblem("long enough passphrase")).toBeNull();
  });
});

describe("reset links", () => {
  it("stores only a hash of the token", async () => {
    const { db } = await setup();
    const made = await createPasswordResetToken(db, { email: " Ada@Example.com " });
    expect(made?.email).toBe("ada@example.com");
    const rows = await db.select().from(verification);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(made?.token);
    expect(rows[0]?.identifier).toMatch(/^password-reset:[0-9a-f]{64}$/);
  });

  it("sets the password once, ends every session, and refuses a reused link", async () => {
    const { db, ada, ben } = await setup();
    await signIn(db, ada);
    await signIn(db, ada);
    await signIn(db, ben);
    const made = await createPasswordResetToken(db, { email: "ada@example.com" });
    const token = made?.token ?? "";
    expect(await peekPasswordResetToken(db, { token })).toEqual({ email: "ada@example.com" });

    expect(await resetPasswordWithToken(db, { token, password: NEW })).toBe("ok");
    expect(await verifyPassword({ hash: await passwordOf(db, ada), password: NEW })).toBe(true);
    expect(await db.select().from(session).where(eq(session.userId, ada))).toHaveLength(0);
    expect(await db.select().from(session).where(eq(session.userId, ben))).toHaveLength(1);

    expect(await peekPasswordResetToken(db, { token })).toBeNull();
    expect(await resetPasswordWithToken(db, { token, password: "another-new-password" })).toBe(
      "invalid"
    );
    expect(await verifyPassword({ hash: await passwordOf(db, ada), password: NEW })).toBe(true);
  });

  it("lets only one of two simultaneous uses win", async () => {
    const { db } = await setup();
    const made = await createPasswordResetToken(db, { email: "ada@example.com" });
    const token = made?.token ?? "";
    const results = await Promise.all([
      resetPasswordWithToken(db, { token, password: NEW }),
      resetPasswordWithToken(db, { token, password: "some-other-password" })
    ]);
    expect(results.filter((result) => result === "ok")).toHaveLength(1);
  });

  it("refuses an expired link and a made-up one", async () => {
    const { db, ada } = await setup();
    const now = new Date("2026-01-01T00:00:00Z");
    const made = await createPasswordResetToken(db, { email: "ada@example.com", now });
    const token = made?.token ?? "";
    const late = new Date(now.getTime() + RESET_TOKEN_TTL_MS + 1000);
    expect(await peekPasswordResetToken(db, { token, now: late })).toBeNull();
    expect(await resetPasswordWithToken(db, { token, password: NEW, now: late })).toBe("invalid");
    expect(await resetPasswordWithToken(db, { token: "nope", password: NEW })).toBe("invalid");
    expect(await verifyPassword({ hash: await passwordOf(db, ada), password: OLD })).toBe(true);
  });

  it("keeps the link alive when the new password is weak", async () => {
    const { db } = await setup();
    const made = await createPasswordResetToken(db, { email: "ada@example.com" });
    const token = made?.token ?? "";
    expect(await resetPasswordWithToken(db, { token, password: "short" })).toBe("short");
    expect(await peekPasswordResetToken(db, { token })).not.toBeNull();
  });

  it("makes nothing for an unknown or disabled address", async () => {
    const { db, ben } = await setup();
    expect(await createPasswordResetToken(db, { email: "nobody@example.com" })).toBeNull();
    await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, ben));
    expect(await createPasswordResetToken(db, { email: "ben@example.com" })).toBeNull();
    expect(await db.select().from(verification)).toHaveLength(0);
  });

  it("stops after a few outstanding links and starts again once they expire", async () => {
    const { db } = await setup();
    const now = new Date("2026-01-01T00:00:00Z");
    for (let index = 0; index < RESET_TOKENS_PER_USER; index += 1) {
      expect(await createPasswordResetToken(db, { email: "ada@example.com", now })).not.toBeNull();
    }
    expect(await createPasswordResetToken(db, { email: "ada@example.com", now })).toBeNull();
    const later = new Date(now.getTime() + RESET_TOKEN_TTL_MS + 1000);
    expect(
      await createPasswordResetToken(db, { email: "ada@example.com", now: later })
    ).not.toBeNull();
  });
});

describe("changing a password", () => {
  it("refuses a wrong current password and changes nothing", async () => {
    const { db, ada } = await setup();
    const kept = await signIn(db, ada);
    expect(await changePassword(db, { userId: ada, current: "wrong", next: NEW })).toBe(
      "wrong-password"
    );
    expect(await verifyPassword({ hash: await passwordOf(db, ada), password: OLD })).toBe(true);
    expect(await db.select().from(session).where(eq(session.id, kept))).toHaveLength(1);
  });

  it("checks the new password before changing it", async () => {
    const { db, ada } = await setup();
    expect(await changePassword(db, { userId: ada, current: OLD, next: "tiny" })).toBe("short");
    expect(await verifyPassword({ hash: await passwordOf(db, ada), password: OLD })).toBe(true);
  });

  it("keeps this session and ends the person's others, and only theirs", async () => {
    const { db, ada, ben } = await setup();
    const kept = await signIn(db, ada);
    await signIn(db, ada);
    await signIn(db, ben);
    expect(
      await changePassword(db, { userId: ada, current: OLD, next: NEW, keepSessionId: kept })
    ).toBe("ok");
    expect(await verifyPassword({ hash: await passwordOf(db, ada), password: NEW })).toBe(true);
    expect(
      (await db.select().from(session).where(eq(session.userId, ada))).map((s) => s.id)
    ).toEqual([kept]);
    expect(await db.select().from(session).where(eq(session.userId, ben))).toHaveLength(1);
    expect(await verifyPassword({ hash: await passwordOf(db, ben), password: OLD })).toBe(true);
  });
});
