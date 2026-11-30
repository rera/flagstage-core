import { eq } from "drizzle-orm";

import { Alert, Badge, Button, EmptyState, PageHeader } from "@flagstage/ui";
import { canChangeTimelineRow } from "@flagstage/core";
import { siteSchedule } from "@flagstage/db";
import {
  buildTimeline,
  describeAlertWindow,
  describeInstant,
  describeSchedule,
  listSiteAlerts,
  runDueSchedules,
  syncScheduleHost,
  type TimelineGroup,
  type TimelineRow
} from "@flagstage/publish";
import { zoneTitle } from "@flagstage/publish/when";

import { endAlertAction } from "../../../../../../../src/alert-actions";
import { AlertPanel } from "../../../../../../../src/alert-form";
import { cancelScheduleAction } from "../../../../../../../src/actions";
import { database, requireSite } from "../../../../../../../src/guard";
import { Page } from "../../../../../../../src/page";
import { SchedulePanel } from "../../../../../../../src/schedule-form";
import { SiteIdentity } from "../../../../../../../src/site-nav";
import { liveHost } from "../../../../../../../src/site-host";

const GROUPS: Array<{ group: TimelineGroup; title: string }> = [
  { group: "active", title: "Active" },
  { group: "upcoming", title: "Upcoming" },
  { group: "past", title: "Past" }
];

const LEVEL_BADGE = { info: "default", warning: "warning", critical: "destructive" } as const;

export default async function SchedulePage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<{ alertError?: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const { alertError } = await searchParams;
  const { principal, site: found } = await requireSite(accountSlug, siteId);
  const db = database();
  const applied = await runDueSchedules(db, new Date()).catch(() => [] as string[]);
  for (const id of applied) await syncScheduleHost(db, id).catch(() => undefined);
  const schedules = await db.select().from(siteSchedule).where(eq(siteSchedule.siteId, siteId));
  const alerts = await listSiteAlerts(db, siteId);
  const now = new Date();
  const timeline = buildTimeline({ schedules, alerts, now });
  const zone = found.timeZone || "UTC";
  const scope = { accountId: found.accountId, siteId: found.id };
  const canPublish = canChangeTimelineRow(principal, "publish", scope);
  const canAlert = canChangeTimelineRow(principal, "alert", scope);
  const empty = GROUPS.every(({ group }) => timeline[group].length === 0);
  return (
    <Page>
      <div className="space-y-4">
        <SiteIdentity name={found.name} status={found.status} host={liveHost(found.slug)} />
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          level={2}
          title="Schedule"
          description={`Scheduled publishes and alerts, in time order. Times use ${zoneTitle(zone)}.`}
        />
        {canAlert ? (
          <AlertPanel siteId={found.id} accountId={found.accountId} timeZone={zone} />
        ) : null}
      </div>
      {alertError ? <Alert variant="destructive">{alertError}</Alert> : null}
      {empty ? (
        <EmptyState
          title="Nothing scheduled"
          description="Use Make changes to schedule a publish, or add an alert that shows on every page for a time."
        />
      ) : (
        GROUPS.map(({ group, title }) =>
          timeline[group].length === 0 ? null : (
            <section key={group} aria-labelledby={`schedule-${group}`} className="space-y-2">
              <h3 id={`schedule-${group}`} className="text-sm font-semibold">
                {title}
              </h3>
              <ul className="divide-y divide-border rounded-xl border border-border">
                {timeline[group].map((row) => (
                  <li
                    key={`${row.type}-${row.type === "alert" ? row.alert.id : row.row.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <Row row={row} zone={zone} now={now} />
                    <Actions
                      row={row}
                      zone={zone}
                      siteId={found.id}
                      accountId={found.accountId}
                      canPublish={canPublish}
                      canAlert={canAlert}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )
        )
      )}
    </Page>
  );
}

function Row({ row, zone, now }: { row: TimelineRow; zone: string; now: Date }) {
  if (row.type === "publish") {
    return (
      <div>
        <p className="text-sm font-medium">
          <Badge className="mr-2 align-middle">Publish</Badge>
          <span>{describeSchedule(row.row, zone)}</span>
        </p>
        <p className="text-xs text-muted-foreground">{row.row.summary}</p>
      </div>
    );
  }
  const { alert } = row;
  return (
    <div>
      <p className="text-sm font-medium">
        <Badge variant={LEVEL_BADGE[alert.level]} className="mr-2 align-middle">
          Alert · {alert.level}
        </Badge>
        {alert.message}
      </p>
      <p className="text-xs text-muted-foreground">
        {describeAlertWindow(alert, (date) => describeInstant(date, zone), now)}
        {alert.href ? ` · links to ${alert.href}` : ""}
      </p>
    </div>
  );
}

function Actions({
  row,
  zone,
  siteId,
  accountId,
  canPublish,
  canAlert
}: {
  row: TimelineRow;
  zone: string;
  siteId: string;
  accountId: string;
  canPublish: boolean;
  canAlert: boolean;
}) {
  if (row.type === "alert") {
    if (!canAlert || row.group === "past") return null;
    const { alert } = row;
    return (
      <div className="flex items-center gap-2">
        <AlertPanel siteId={siteId} accountId={accountId} timeZone={zone} alert={alert} />
        <form action={endAlertAction}>
          <input type="hidden" name="siteId" value={siteId} />
          <input type="hidden" name="accountId" value={accountId} />
          <input type="hidden" name="alertId" value={alert.id} />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            aria-label={`${row.group === "upcoming" ? "Remove" : "End"} alert: ${alert.message}`}
          >
            {row.group === "upcoming" ? "Remove" : "End"}
          </Button>
        </form>
      </div>
    );
  }
  const item = row.row;
  if (!canPublish || (item.status !== "scheduled" && item.status !== "live")) return null;
  return (
    <div className="flex items-center gap-2">
      {item.status === "scheduled" ? (
        <SchedulePanel siteId={siteId} accountId={accountId} timeZone={zone} scheduleId={item.id} />
      ) : null}
      <form action={cancelScheduleAction}>
        <input type="hidden" name="siteId" value={siteId} />
        <input type="hidden" name="accountId" value={accountId} />
        <input type="hidden" name="scheduleId" value={item.id} />
        <Button type="submit" variant="outline" size="sm">
          Cancel
        </Button>
      </form>
    </div>
  );
}
