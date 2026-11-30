import { createHash, randomBytes, randomUUID } from "node:crypto";

import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, count, eq, gt, like, lt, ne } from "drizzle-orm";

import { authAccount, session, user, verification, type Database } from "@flagstage/db";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
/** Links one person can have outstanding at once. A further request is dropped without a signal. */
export const RESET_TOKENS_PER_USER = 3;

const RESET_PREFIX = "password-reset:";

export type PasswordProblem = "short" | "long" | "same-as-email";

export function passwordProblem(password: string, email?: string): PasswordProblem | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "short";
  if (password.length > PASSWORD_MAX_LENGTH) return "long";
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) return "same-as-email";
  return null;
}

function tokenIdentifier(token: string): string {
  return `${RESET_PREFIX}${createHash("sha256").update(token).digest("hex")}`;
}

/**
 * Makes a single-use reset token for the person with this email. Only the hash
 * is stored, so a database read cannot be turned into a working link. Returns
 * null for an unknown, disabled, or rate-limited address; the caller must not
 * let the difference show.
 */
export async function createPasswordResetToken(
  db: Database,
  input: { email: string; now?: Date }
): Promise<{ email: string; token: string } | null> {
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  const people = await db.select().from(user).where(eq(user.email, email)).limit(1);
  const person = people[0];
  if (!person || person.disabledAt) return null;
  await db
    .delete(verification)
    .where(and(like(verification.identifier, `${RESET_PREFIX}%`), lt(verification.expiresAt, now)));
  const outstanding = await db
    .select({ total: count() })
    .from(verification)
    .where(
      and(like(verification.identifier, `${RESET_PREFIX}%`), eq(verification.value, person.id))
    );
  if ((outstanding[0]?.total ?? 0) >= RESET_TOKENS_PER_USER) return null;
  const token = randomBytes(32).toString("base64url");
  await db.insert(verification).values({
    id: randomUUID(),
    identifier: tokenIdentifier(token),
    value: person.id,
    expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS),
    createdAt: now,
    updatedAt: now
  });
  return { email: person.email, token };
}

/** The email the token resets, or null when it is unknown, used, or expired. Does not use the token. */
export async function peekPasswordResetToken(
  db: Database,
  input: { token: string; now?: Date }
): Promise<{ email: string } | null> {
  const rows = await db
    .select({ email: user.email })
    .from(verification)
    .innerJoin(user, eq(user.id, verification.value))
    .where(
      and(
        eq(verification.identifier, tokenIdentifier(input.token)),
        gt(verification.expiresAt, input.now ?? new Date())
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

async function storePassword(
  db: Pick<Database, "select" | "update" | "insert">,
  id: string,
  hashed: string
) {
  const now = new Date();
  const credentials = await db
    .select({ id: authAccount.id })
    .from(authAccount)
    .where(and(eq(authAccount.userId, id), eq(authAccount.providerId, "credential")))
    .limit(1);
  if (credentials[0]) {
    await db
      .update(authAccount)
      .set({ password: hashed, updatedAt: now })
      .where(eq(authAccount.id, credentials[0].id));
    return;
  }
  await db.insert(authAccount).values({
    id: randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: hashed,
    createdAt: now,
    updatedAt: now
  });
}

/**
 * Spends the token, sets the password, and signs the person out everywhere.
 * The token is deleted in the same statement that checks it, so two requests
 * with one link cannot both succeed.
 */
export async function resetPasswordWithToken(
  db: Database,
  input: { token: string; password: string; now?: Date }
): Promise<"ok" | "invalid" | PasswordProblem> {
  const now = input.now ?? new Date();
  const peeked = await peekPasswordResetToken(db, { token: input.token, now });
  if (!peeked) return "invalid";
  const problem = passwordProblem(input.password, peeked.email);
  if (problem) return problem;
  const hashed = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const spent = await tx
      .delete(verification)
      .where(
        and(
          eq(verification.identifier, tokenIdentifier(input.token)),
          gt(verification.expiresAt, now)
        )
      )
      .returning({ userId: verification.value });
    const userId = spent[0]?.userId;
    if (!userId) return "invalid" as const;
    await storePassword(tx, userId, hashed);
    await tx.delete(session).where(eq(session.userId, userId));
    await tx
      .delete(verification)
      .where(
        and(like(verification.identifier, `${RESET_PREFIX}%`), eq(verification.value, userId))
      );
    return "ok" as const;
  });
}

/**
 * Changes a password the person knows. Every other session ends; the one named
 * by keepSessionId stays signed in.
 */
export async function changePassword(
  db: Database,
  input: { userId: string; current: string; next: string; keepSessionId?: string }
): Promise<"ok" | "wrong-password" | PasswordProblem> {
  const people = await db.select().from(user).where(eq(user.id, input.userId)).limit(1);
  const person = people[0];
  if (!person) return "wrong-password";
  const credentials = await db
    .select()
    .from(authAccount)
    .where(and(eq(authAccount.userId, person.id), eq(authAccount.providerId, "credential")))
    .limit(1);
  const stored = credentials[0]?.password;
  if (!stored || !(await verifyPassword({ hash: stored, password: input.current }))) {
    return "wrong-password";
  }
  const problem = passwordProblem(input.next, person.email);
  if (problem) return problem;
  const hashed = await hashPassword(input.next);
  await db.transaction(async (tx) => {
    await storePassword(tx, person.id, hashed);
    await tx
      .delete(session)
      .where(
        input.keepSessionId
          ? and(eq(session.userId, person.id), ne(session.id, input.keepSessionId))
          : eq(session.userId, person.id)
      );
  });
  return "ok";
}
