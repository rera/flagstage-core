import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { accountSkill, skillRevision, type Database } from "@flagstage/db";

import { can, type Principal } from "./policy";
import { isSkillSlug } from "./skill-file";

const ACCOUNT_SKILL_NAME_MAX = 80;
const ACCOUNT_SKILL_SLUG_MAX = 48;

const FORBIDDEN = "You do not have permission to change this account's skills.";

function oneLine(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * The slug is the skill's address, so it comes from the name and never changes.
 * It must pass `isSkillSlug`, or the editor's save route refuses the skill.
 */
export function accountSkillSlug(name: string): string | null {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, ACCOUNT_SKILL_SLUG_MAX)
    .replace(/^-+|-+$/g, "");
  return isSkillSlug(slug) ? slug : null;
}

export async function createAccountSkill(
  db: Database,
  principal: Principal,
  input: { accountId: string; name: string; description?: string }
): Promise<{ slug: string } | { error: string }> {
  if (!can(principal, "skill.edit", { accountId: input.accountId })) return { error: FORBIDDEN };
  const name = oneLine(input.name);
  const slug = accountSkillSlug(name);
  if (!slug) return { error: "Give the skill a name with at least one letter or number." };
  if (name.length > ACCOUNT_SKILL_NAME_MAX) {
    return { error: `Keep the name to ${ACCOUNT_SKILL_NAME_MAX} characters or fewer.` };
  }
  const created = await db
    .insert(accountSkill)
    .values({
      id: randomUUID(),
      accountId: input.accountId,
      slug,
      name,
      description: oneLine(input.description ?? "")
    })
    .onConflictDoNothing()
    .returning({ id: accountSkill.id });
  if (created.length === 0) return { error: "This account already has a skill with that name." };
  await db.insert(skillRevision).values({
    id: randomUUID(),
    accountId: input.accountId,
    slug,
    actorUserId: principal.id,
    action: "Created"
  });
  return { slug };
}

export async function deleteAccountSkill(
  db: Database,
  principal: Principal,
  input: { accountId: string; slug: string }
): Promise<{ error?: string }> {
  if (!can(principal, "skill.edit", { accountId: input.accountId })) return { error: FORBIDDEN };
  const removed = await db
    .delete(accountSkill)
    .where(and(eq(accountSkill.accountId, input.accountId), eq(accountSkill.slug, input.slug)))
    .returning({ id: accountSkill.id });
  if (removed.length === 0) return { error: "That skill no longer exists." };
  await db.insert(skillRevision).values({
    id: randomUUID(),
    accountId: input.accountId,
    slug: input.slug,
    actorUserId: principal.id,
    action: "Deleted"
  });
  return {};
}
