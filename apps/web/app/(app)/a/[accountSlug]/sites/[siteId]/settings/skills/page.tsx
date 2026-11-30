import { PageHeader } from "@flagstage/ui";

import { requireSite } from "../../../../../../../../src/guard";
import { Page } from "../../../../../../../../src/page";
import { SiteSettingsNav } from "../../../../../../../../src/site-settings-nav";
import { SiteIdentity } from "../../../../../../../../src/site-nav";
import { listSiteSkills } from "../../../../../../../../src/skill-save";
import { SkillList } from "../../../../../../../../src/skills-ui";
import { liveHost } from "../../../../../../../../src/site-host";

export default async function SiteSkillsPage({
  params
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const { account: foundAccount, site: found } = await requireSite(accountSlug, siteId);
  const skills = await listSiteSkills(found.id);
  const base = `/a/${accountSlug}/sites/${found.id}`;
  return (
    <Page>
      <SiteIdentity name={found.name} status={found.status} host={liveHost(found.slug)} />
      <SiteSettingsNav base={base} current="skills" />
      <PageHeader
        level={2}
        title="Skills"
        description={`The agent follows these skills on ${found.name}. It also follows the ${foundAccount.name} account skills.`}
      />
      <SkillList skills={skills} hrefFor={(skill) => `${base}/skills/${skill.slug}`} />
    </Page>
  );
}
