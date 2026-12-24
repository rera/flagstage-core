"use server";

import { redirect } from "next/navigation";

import { account } from "@flagstage/db";
import { createAccountSkill, deleteAccountSkill } from "@flagstage/core";
import { eq } from "drizzle-orm";

import { database, requirePrincipal, requireSkills } from "./guard";

async function accountSlug(accountId: string) {
  const rows = await database()
    .select({ slug: account.slug })
    .from(account)
    .where(eq(account.id, accountId))
    .limit(1);
  return rows[0]?.slug;
}

export async function createAccountSkillAction(
  _previous: { error?: string } | null,
  formData: FormData
) {
  requireSkills();
  const principal = await requirePrincipal();
  const accountId = String(formData.get("accountId") ?? "");
  const result = await createAccountSkill(database(), principal, {
    accountId,
    name: String(formData.get("name") ?? ""),
    description: String(formData.get("description") ?? "")
  });
  if ("error" in result) return result;
  const slug = await accountSlug(accountId);
  redirect(slug ? `/a/${slug}/skills/${result.slug}` : "/");
}

export async function deleteAccountSkillAction(formData: FormData) {
  requireSkills();
  const principal = await requirePrincipal();
  const accountId = String(formData.get("accountId") ?? "");
  await deleteAccountSkill(database(), principal, {
    accountId,
    slug: String(formData.get("slug") ?? "")
  });
  const slug = await accountSlug(accountId);
  redirect(slug ? `/a/${slug}/skills` : "/");
}
