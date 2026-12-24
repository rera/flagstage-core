import { eq } from "drizzle-orm";

import { can } from "@flagstage/core";
import { accountSkill } from "@flagstage/db";
import { PageHeader, buttonVariants } from "@flagstage/ui";

import { database, requireAccount, requireSkills } from "../../../../../src/guard";
import { Page } from "../../../../../src/page";
import { NewSkillDialog } from "../../../../../src/skill-dialogs";
import { createAccountSkillAction } from "../../../../../src/skill-actions";
import { SkillList } from "../../../../../src/skills-ui";

export default async function AccountSkillsPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string }>;
  searchParams: Promise<{ dialog?: string }>;
}) {
  requireSkills();
  const { accountSlug } = await params;
  const query = await searchParams;
  const { principal, account: found } = await requireAccount(accountSlug);
  const skills = (
    await database().select().from(accountSkill).where(eq(accountSkill.accountId, found.id))
  )
    .map((skill) => ({
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      body: skill.body
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  const canEdit = can(principal, "skill.edit", { accountId: found.id });
  return (
    <Page>
      <PageHeader
        title="Skills"
        description="The agent follows these skills on every site in this account."
        actions={
          canEdit ? (
            <a href="?dialog=new" className={buttonVariants()}>
              New skill
            </a>
          ) : undefined
        }
      />
      <SkillList skills={skills} hrefFor={(skill) => `/a/${found.slug}/skills/${skill.slug}`} />
      {canEdit && query.dialog === "new" ? (
        <NewSkillDialog
          action={createAccountSkillAction}
          closeHref={`/a/${found.slug}/skills`}
          accountId={found.id}
        />
      ) : null}
    </Page>
  );
}
