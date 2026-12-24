import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";

import { can, skillSourceFromParts } from "@flagstage/core";
import { accountSkill } from "@flagstage/db";
import { buttonVariants } from "@flagstage/ui";

import { database, requireAccount, requireSkills } from "../../../../../../src/guard";
import { RemovePersonDialog } from "../../../../../../src/people-dialogs";
import { deleteAccountSkillAction } from "../../../../../../src/skill-actions";
import { skillHistory } from "../../../../../../src/skill-save";
import { SkillEditor } from "../../../../../../src/skills-ui";

export default async function AccountSkillPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; slug: string }>;
  searchParams: Promise<{ dialog?: string }>;
}) {
  requireSkills();
  const { accountSlug, slug } = await params;
  const query = await searchParams;
  const { principal, account: found } = await requireAccount(accountSlug);
  if (!can(principal, "skill.read", { accountId: found.id })) notFound();
  const rows = await database()
    .select()
    .from(accountSkill)
    .where(and(eq(accountSkill.accountId, found.id), eq(accountSkill.slug, slug)))
    .limit(1);
  const skill = rows[0];
  if (!skill) notFound();
  const canEdit = can(principal, "skill.edit", { accountId: found.id });
  const history = await skillHistory({ accountId: found.id, slug });
  const page = `/a/${found.slug}/skills/${skill.slug}`;
  return (
    <>
      <SkillEditor
        skill={{
          slug: skill.slug,
          name: skill.name,
          description: skill.description,
          body: skill.body
        }}
        source={skillSourceFromParts(skill)}
        backHref={`/a/${found.slug}/skills`}
        backLabel="Skills"
        scope="The agent follows this skill on every site in this account."
        readOnly={!canEdit}
        saveAction={canEdit ? `/api/accounts/${found.id}/skills/${skill.slug}` : undefined}
        history={history}
        actions={
          canEdit ? (
            <a href="?dialog=delete" className={buttonVariants({ variant: "outline" })}>
              Delete
            </a>
          ) : undefined
        }
      />
      {canEdit && query.dialog === "delete" ? (
        <RemovePersonDialog
          action={deleteAccountSkillAction}
          closeHref={page}
          title={`Delete ${skill.name}`}
          body="The agent will stop following this skill on every site in this account. This cannot be undone."
          confirmLabel="Delete skill"
          hidden={{ accountId: found.id, slug: skill.slug }}
        />
      ) : null}
    </>
  );
}
