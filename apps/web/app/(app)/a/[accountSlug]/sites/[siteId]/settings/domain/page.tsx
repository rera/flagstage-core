import { eq } from "drizzle-orm";

import { loadConfig } from "@flagstage/config";
import { can } from "@flagstage/core";
import { siteDomain } from "@flagstage/db";
import { failStalePublishRuns, latestPublishRun } from "@flagstage/publish";
import { summarizeDomains } from "@flagstage/plugins";
import { Alert, PageHeader, t } from "@flagstage/ui";

import {
  DnsTab,
  DomainTabNav,
  RedirectsTab,
  RoutingTab,
  parseDomainTab
} from "../../../../../../../../src/domain-tabs";
import { database, requireSite } from "../../../../../../../../src/guard";
import { Page } from "../../../../../../../../src/page";
import {
  readDraftPluginsFile,
  readLivePluginsFile
} from "../../../../../../../../src/plugin-config";
import { PublishPanel, publishNeedsAttention } from "../../../../../../../../src/publish-panel";
import { liveHost } from "../../../../../../../../src/publish-edge";
import { SiteSettingsNav } from "../../../../../../../../src/site-settings-nav";
import { SiteIdentity } from "../../../../../../../../src/site-nav";

const lead = "How visitors reach this site: its DNS records, routes to other apps, and redirects.";

type Query = {
  tab?: string;
  host?: string;
  edit?: string;
  add?: string;
  saved?: string;
  error?: string;
  path?: string;
  origin?: string;
  from?: string;
  to?: string;
  status?: string;
};

export default async function DomainPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<Query>;
}) {
  const { accountSlug, siteId } = await params;
  const query = await searchParams;
  const { principal, site: found } = await requireSite(accountSlug, siteId);
  const scope = { accountId: found.accountId, siteId: found.id };
  const siteBase = `/a/${accountSlug}/sites/${found.id}`;
  const base = `${siteBase}/settings/domain`;
  const primary = liveHost(found.slug);
  const header = (
    <>
      <div className="space-y-4">
        <SiteIdentity name={found.name} status={found.status} host={`${found.slug}.localhost`} />
      </div>
      <SiteSettingsNav base={siteBase} current="domain" />
    </>
  );

  if (!can(principal, "site.domains", scope)) {
    return (
      <Page>
        {header}
        <PageHeader level={2} title={t("domains.title")} description={lead} />
        <Alert>Only a site owner or an account admin can view or change the domain.</Alert>
      </Page>
    );
  }

  const tab = parseDomainTab(query.tab);
  const db = database();
  await failStalePublishRuns(db, siteId);
  const publishRun = await latestPublishRun(db, siteId);
  const domains = await db.select().from(siteDomain).where(eq(siteDomain.siteId, siteId));
  const hosts = [primary, ...domains.map((domain) => domain.hostname)];
  const host = query.host && hosts.includes(query.host) ? query.host : primary;
  const [draft, live] = await Promise.all([
    readDraftPluginsFile(found.id),
    readLivePluginsFile(found.id)
  ]);
  const summary = summarizeDomains(draft, live);
  const published = Boolean(found.currentSnapshotId);
  const canPublish = can(principal, "site.publish", scope);
  const edgeLimited = loadConfig().HOSTMAP_DRIVER === "cloudfront-kvs";
  const adding = query.add === "1";
  const values = {
    path: query.path,
    origin: query.origin,
    from: query.from,
    to: query.to,
    status: query.status
  };

  return (
    <Page>
      {header}
      <PageHeader level={2} title={t("domains.title")} description={lead} />
      <DomainTabNav base={base} current={tab} />
      {query.error ? <Alert variant="destructive">{query.error}</Alert> : null}
      <PublishPanel
        run={publishRun}
        siteId={found.id}
        checksHref={`${siteBase}/edit`}
        canRetry={canPublish}
        retryNext={`${base}?saved=applied`}
      />
      {query.saved === "applied" ? (
        publishNeedsAttention(publishRun) ? null : (
          <Alert>Applied. The site is live with these changes.</Alert>
        )
      ) : query.saved ? (
        <Alert>Saved to your draft. Apply changes to put it live.</Alert>
      ) : null}
      {tab === "dns" ? (
        <DnsTab
          scope={{ siteId: found.id, accountId: found.accountId }}
          hostname={primary}
          domains={domains}
          canManage
        />
      ) : null}
      {tab === "routing" ? (
        <RoutingTab
          scope={{ siteId: found.id, accountId: found.accountId }}
          base={base}
          hosts={hosts}
          host={host}
          summary={summary.routes}
          published={published}
          canPublish={canPublish}
          editing={query.edit ?? null}
          adding={adding}
          values={values}
        />
      ) : null}
      {tab === "redirects" ? (
        <RedirectsTab
          scope={{ siteId: found.id, accountId: found.accountId }}
          base={base}
          summary={summary.redirects}
          published={published}
          canPublish={canPublish}
          edgeLimited={edgeLimited}
          editing={query.edit ?? null}
          adding={adding}
          values={values}
        />
      ) : null}
    </Page>
  );
}
