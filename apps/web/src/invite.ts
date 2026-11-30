import { eq } from "drizzle-orm";

import { hashToken } from "@flagstage/core";
import { invitation, user, type Database } from "@flagstage/db";

/** Invitation tokens are 32 characters; a longer value is never one, so it is not hashed. */
export const INVITE_TOKEN_MAX_LENGTH = 200;

export { INVITE_NAME_MAX_LENGTH } from "./invite-limits";

/** The invitation for this token while it is still pending and unexpired, otherwise null. */
export async function pendingInvitation(db: Database, token: string, now = new Date()) {
  if (!token || token.length > INVITE_TOKEN_MAX_LENGTH) return null;
  const rows = await db
    .select()
    .from(invitation)
    .where(eq(invitation.tokenHash, hashToken(token)))
    .limit(1);
  const found = rows[0];
  if (!found || found.status !== "pending" || found.expiresAt.getTime() < now.getTime()) {
    return null;
  }
  return found;
}

export async function userExistsFor(db: Database, email: string): Promise<boolean> {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email.trim().toLowerCase()))
    .limit(1);
  return rows.length > 0;
}
