import { eq, inArray } from "drizzle-orm";

import { visitsInRange } from "@flagstage/analytics";
import { loadConfig } from "@flagstage/config";
import { can, SITE_ROLE_LABEL, SITE_ROLES, type SiteRole } from "@flagstage/core";
import {
  analyticsDaily,
  analyticsEvent,
  importRun,
  membership,
  siteDomain,
  siteMembership,
  siteSchedule,
  snapshot,
  user
} from "@flagstage/db";
import {
  activeSiteAlerts,
  describeSchedule,
  displayedSiteStatus,
  failStalePublishRuns,
  isActivePublish,
  isStaleGoLive,
  latestPublishRun,
  retryOf,
  type PublishInput
} from "@flagstage/publish";
import { createBlobStore } from "@flagstage/storage";
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Panel,
  Row,
  Rows,
  buttonVariants,
  cn,
  t
} from "@flagstage/ui";

import { approveSiteAction, rollbackAction } from "../../../../../../src/actions";
import { assessRetry } from "../../../../../../src/import-retry";
import { RetryImportForm, retryRefusal } from "../../../../../../src/retry-import-form";
import { database, requireSite } from "../../../../../../src/guard";
import { failDeadImports } from "../../../../../../src/import-task";
import { ImportProgressPanel, ImportResultPanel } from "../../../../../../src/import-panels";
import { readImportProgress } from "../../../../../../src/import-review";
import { readSnapshotImport } from "../../../../../../src/import-snapshot";
import { ImportWatch } from "../../../../../../src/import-watch";
import { Hostname } from "../../../../../../src/hostname";
import { LocalTime } from "../../../../../../src/local-time";
import { Page } from "../../../../../../src/page";
import { PublishPanel } from "../../../../../../src/publish-panel";
import { SiteIdentity } from "../../../../../../src/site-nav";
import { historyActor, versionLabel } from "../../../../../../src/time";
import { liveHost } from "../../../../../../src/site-host";

function isSiteRole(role: string): role is SiteRole {
  return (SITE_ROLES as readonly string[]).includes(role);
}

const ROLE_RANK: Record<string, number> = {
  Owner: 0,
  Editor: 1,
  Viewer: 2,
  Analyst: 3,
  "Account admin": 4
};

export default async function SiteOverviewPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<{ error?: string; retry?: string; publish?: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const query = await searchParams;
  const refusal = retryRefusal(query.retry);
  const { principal, site: loaded } = await requireSite(accountSlug, siteId);
  const db = database();
  await failStalePublishRuns(db, siteId);
  const publishRun = await latestPublishRun(db, siteId);
  const swept =
    loaded.status === "importing" && (await failDeadImports(db, siteId)) > 0
      ? { ...loaded, status: "failed" }
      : loaded;
  const found = { ...swept, status: displayedSiteStatus(swept, publishRun) };
  const publishing = isActivePublish(publishRun);
  const goLiveFailed = publishRun?.status === "failed" && publishRun.kind === "go-live";
  // Retrying would be refused: the site has published a different version since. A retry that
  // only writes the host mapping does not publish the old version, so it stays.
  const goLiveSuperseded =
    goLiveFailed &&
    retryOf(publishRun)?.kind !== "host-map" &&
    isStaleGoLive(found.currentSnapshotId, (publishRun?.input as PublishInput | null)?.snapshotId);
  const base = `/a/${accountSlug}/sites/${found.id}`;
  const host = liveHost(found.slug);
  const zone = found.timeZone || "UTC";
  const snaps = (await db.select().from(snapshot).where(eq(snapshot.siteId, siteId))).sort(
    (left, right) => right.createdAt.getTime() - left.createdAt.getTime()
  );
  const current = snaps.find((item) => item.id === found.currentSnapshotId);
  const schedules = await db.select().from(siteSchedule).where(eq(siteSchedule.siteId, siteId));
  const upcoming = schedules
    .filter((item) => item.status === "scheduled")
    .sort((left, right) => left.publishAt.getTime() - right.publishAt.getTime());
  const alerts = await activeSiteAlerts(db, siteId);
  const domains = await db.select().from(siteDomain).where(eq(siteDomain.siteId, siteId));
  const daily = await db.select().from(analyticsDaily).where(eq(analyticsDaily.siteId, siteId));
  const recent = await db.select().from(analyticsEvent).where(eq(analyticsEvent.siteId, siteId));
  const week = visitsInRange(
    daily,
    recent.map((event) => ({
      siteId: event.siteId,
      path: event.path,
      referrer: event.referrer,
      visitorHash: event.visitorHash,
      createdAt: event.createdAt
    })),
    new Date(),
    7
  );
  const pageviews = week.reduce((sum, row) => sum + row.pageviews, 0);
  const visitors = week.reduce((sum, row) => sum + row.visitors, 0);
  const members = await db
    .select()
    .from(membership)
    .where(eq(membership.accountId, found.accountId));
  const grants = await db.select().from(siteMembership).where(eq(siteMembership.siteId, siteId));
  const personIds = [
    ...new Set([
      ...members.map((member) => member.userId),
      ...grants.map((grant) => grant.userId),
      ...snaps.map((item) => item.createdBy).filter((id): id is string => Boolean(id))
    ])
  ];
  const people =
    personIds.length === 0 ? [] : await db.select().from(user).where(inArray(user.id, personIds));
  const byId = new Map(people.map((person) => [person.id, person]));
  const seen = new Set<string>();
  const access = grants.flatMap((grant) => {
    if (!isSiteRole(grant.role)) return [];
    const email = byId.get(grant.userId)?.email;
    if (!email) return [];
    seen.add(grant.userId);
    return [{ id: grant.id, email, role: SITE_ROLE_LABEL[grant.role] }];
  });
  for (const member of members) {
    if (member.role !== "account_admin" || seen.has(member.userId)) continue;
    const email = byId.get(member.userId)?.email;
    if (!email) continue;
    access.push({ id: member.id, email, role: "Account admin" });
  }
  access.sort(
    (left, right) =>
      (ROLE_RANK[left.role] ?? 9) - (ROLE_RANK[right.role] ?? 9) ||
      left.email.localeCompare(right.email)
  );
  const history = snaps.slice(0, 3);
  const canPublish = can(principal, "site.publish", {
    accountId: found.accountId,
    siteId: found.id
  });
  const canAnalytics = can(principal, "analytics.read", {
    accountId: found.accountId,
    siteId: found.id
  });
  const pending = snaps.find((item) => item.kind === "import");
  const showGoLive =
    canPublish && !found.currentSnapshotId && found.status === "preview" && Boolean(pending);
  const runs = (await db.select().from(importRun).where(eq(importRun.siteId, siteId))).sort(
    (left, right) => left.updatedAt.getTime() - right.updatedAt.getTime()
  );
  const latest = runs.at(-1);
  const importing = found.status === "importing";
  const canRetry =
    (found.status === "failed" || importing) &&
    can(principal, "site.manage", { accountId: found.accountId, siteId: found.id }) &&
    assessRetry({ sourceUrl: found.sourceUrl, runs }).ok;
  const progress = readImportProgress(latest?.stats);
  const summary =
    showGoLive && pending
      ? await readSnapshotImport(
          createBlobStore(loadConfig()),
          pending.storagePrefix,
          latest?.stats,
          latest?.fidelityReport,
          found.id
        )
      : null;
  const canEdit = can(principal, "site.edit", { accountId: found.accountId, siteId: found.id });
  const cards = {
    history,
    found,
    zone,
    byId,
    canPublish,
    publishing,
    base,
    host,
    upcoming,
    domains,
    pageviews,
    visitors,
    access,
    accountSlug
  };
  const actions =
    summary || canEdit ? (
      <>
        {canEdit ? (
          <a
            href={`${base}/edit`}
            className={buttonVariants({
              variant: summary ? "outline" : "default",
              className: "md:hidden"
            })}
          >
            Make changes
          </a>
        ) : null}
        {summary && !goLiveFailed ? (
          <form action={approveSiteAction}>
            <input type="hidden" name="siteId" value={found.id} />
            <input type="hidden" name="accountId" value={found.accountId} />
            <input type="hidden" name="snapshotId" value={pending?.id ?? ""} />
            <Button type="submit">Go live</Button>
          </form>
        ) : null}
      </>
    ) : null;
  return (
    <Page>
      {importing ? <ImportWatch siteId={found.id} /> : null}
      <SiteIdentity
        name={found.name}
        status={found.status}
        host={host}
        published={current ? current.createdAt.toISOString() : null}
        actions={actions}
      />
      {alerts.length > 0 ? (
        <section aria-label="Active alerts" className="space-y-2">
          {alerts.map((alert) => (
            <Alert
              key={alert.id}
              variant={
                alert.level === "critical"
                  ? "destructive"
                  : alert.level === "warning"
                    ? "warning"
                    : "default"
              }
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span>
                <strong className="font-semibold">Alert showing on every page:</strong>{" "}
                {alert.message}
              </span>
              <a href={`${base}/schedule`} className="font-medium underline">
                Manage on Schedule
              </a>
            </Alert>
          ))}
        </section>
      ) : null}
      {refusal ? <Alert variant="destructive">{refusal}</Alert> : null}
      {importing ? <ImportProgressPanel progress={progress} /> : null}
      {query.publish === "busy" ? <Alert variant="warning">{t("publish.busy")}</Alert> : null}
      {query.publish === "live" ? (
        <Alert variant="warning">{t("publish.alreadyLive")}</Alert>
      ) : null}
      <PublishPanel
        run={publishRun}
        siteId={found.id}
        checksHref={`${base}/edit`}
        canRetry={canPublish && query.publish !== "live" && !goLiveSuperseded}
      />
      {found.status === "failed" ? (
        <Alert variant="destructive">{latest?.error || t("sites.failed")}</Alert>
      ) : null}
      {canRetry ? <RetryImportForm siteId={found.id} /> : null}
      {!importing &&
      !publishing &&
      !summary &&
      found.draftSnapshotId &&
      found.draftSnapshotId !== found.currentSnapshotId ? (
        <p role="status" className="rounded-md border border-border bg-card px-4 py-3 text-sm">
          A draft is waiting to go live.
        </p>
      ) : null}
      {!importing && !summary && upcoming[0] ? (
        <p className="rounded-md border border-border bg-card px-4 py-3 text-sm">
          {describeSchedule(upcoming[0], zone)}
        </p>
      ) : null}
      {summary ? (
        <ImportResultPanel summary={summary} history={<HistoryCard {...cards} />} />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
          <HistoryCard {...cards} />
          <ScheduledCard {...cards} />
          <DomainCard {...cards} />
          {importing || !canAnalytics ? null : <AnalyticsCard {...cards} />}
          {importing ? null : (
            <PeopleCard {...cards} span={canAnalytics ? "xl:col-span-2" : "xl:col-span-3"} />
          )}
        </div>
      )}
    </Page>
  );
}

type Cards = {
  history: Array<{
    id: string;
    kind: string;
    createdAt: Date;
    createdBy: string | null;
  }>;
  found: {
    id: string;
    accountId: string;
    currentSnapshotId: string | null;
  };
  zone: string;
  byId: Map<string, { name: string | null; email: string }>;
  canPublish: boolean;
  publishing: boolean;
  base: string;
  host: string;
  upcoming: Array<Parameters<typeof describeSchedule>[0]>;
  domains: Array<{ id: string; hostname: string; status: string }>;
  pageviews: number;
  visitors: number;
  access: Array<{ id: string; email: string; role: string }>;
  accountSlug: string;
};

const muted = "px-4 py-3 text-sm text-muted-foreground";

function HistoryCard({ history, found, byId, canPublish, publishing }: Cards) {
  return (
    <Panel title="History" flush>
      {history.length === 0 ? (
        <p className={muted}>Versions show up after the import finishes.</p>
      ) : (
        <Rows>
          {history.map((item) => {
            const label = versionLabel(item.kind, item.id, found.currentSnapshotId);
            const shown = item.kind === "import" && label !== "Published" ? "Import" : label;
            const who = item.createdBy ? byId.get(item.createdBy) : undefined;
            const restore =
              canPublish && label === "Published" && item.id !== found.currentSnapshotId;
            return (
              <Row key={item.id}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{shown}</span>
                  <span className="block truncate text-muted-foreground">
                    {historyActor(item.kind, who)}
                  </span>
                </span>
                <span className="shrink-0 text-muted-foreground">
                  <LocalTime value={item.createdAt.toISOString()} />
                </span>
                {restore ? (
                  <form action={rollbackAction}>
                    <input type="hidden" name="siteId" value={found.id} />
                    <input type="hidden" name="accountId" value={found.accountId} />
                    <input type="hidden" name="snapshotId" value={item.id} />
                    <Button type="submit" variant="outline" size="sm" disabled={publishing}>
                      Restore
                    </Button>
                  </form>
                ) : null}
              </Row>
            );
          })}
        </Rows>
      )}
    </Panel>
  );
}

const link = "text-sm font-medium text-primary hover:underline";

function ScheduledCard({ upcoming, base, zone }: Cards) {
  return (
    <Panel
      title="Schedule"
      action={
        <a href={`${base}/schedule`} className={link}>
          Open schedule
        </a>
      }
    >
      {upcoming.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing scheduled. When a draft looks right, use Make changes to pick a time.
        </p>
      ) : (
        <ul className="space-y-2 text-sm">
          {upcoming.map((item) => (
            <li key={item.id} className="font-medium">
              {describeSchedule(item, zone)}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function DomainCard({ domains, base, host }: Cards) {
  return (
    <Panel
      title="Domain"
      action={
        <a href={`${base}/settings/domain`} className={link}>
          Domain settings
        </a>
      }
    >
      {domains.length === 0 ? (
        <>
          <p className="text-sm text-muted-foreground">
            No custom domain yet. It still answers on{" "}
            <Hostname value={host} link className="font-mono" />.
          </p>
          <a href={`${base}/settings/domain`} className={cn(link, "mt-2 inline-block")}>
            Add a domain
          </a>
        </>
      ) : (
        <ul className="space-y-2 text-sm">
          {domains.map((domain) => (
            <li key={domain.id} className="flex min-w-0 items-center justify-between gap-3">
              <Hostname value={domain.hostname} truncate className="font-mono text-xs" />
              <Badge
                variant={domain.status === "active" ? "success" : "warning"}
                className="shrink-0"
              >
                {domain.status}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function AnalyticsCard({ pageviews, visitors, base }: Cards) {
  return (
    <Panel
      title="Analytics"
      action={
        <a href={`${base}/analytics`} className={link}>
          Last 7 days
        </a>
      }
    >
      {pageviews === 0 ? (
        <p className="text-sm text-muted-foreground">
          No visitors yet. Visits show up after the site is live.
        </p>
      ) : (
        <>
          <p className="text-2xl font-semibold tracking-tight tabular-nums">{pageviews}</p>
          <p className="text-sm text-muted-foreground">
            page views · {visitors} {visitors === 1 ? "visitor" : "visitors"}
          </p>
        </>
      )}
    </Panel>
  );
}

function PeopleCard({ access, base, span }: Cards & { span: string }) {
  return (
    <Panel
      title="People"
      className={cn("lg:col-span-2", span)}
      action={
        <a href={`${base}/settings/people`} className={link}>
          Manage access
        </a>
      }
    >
      {access.length === 0 ? (
        <EmptyState title="No one has access yet" description="Invite someone from the account." />
      ) : (
        <ul className="grid gap-x-8 gap-y-2 text-sm md:grid-cols-2">
          {access.map((person) => (
            <li key={person.id} className="flex min-w-0 items-center justify-between gap-3">
              <span className="min-w-0 truncate">{person.email}</span>
              <span className="shrink-0 text-muted-foreground">{person.role}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
