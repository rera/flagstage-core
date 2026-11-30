import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";

import { pageviewsByDay, topPages, visitsInRange } from "@flagstage/analytics";
import { analyticsDaily, analyticsEvent } from "@flagstage/db";
import {
  EmptyState,
  PageHeader,
  Panel,
  StatRow,
  Table,
  TableBody,
  TableCell,
  TableRow,
  t,
  type MessageKey
} from "@flagstage/ui";

import { can } from "@flagstage/core";

import { database, requireSite } from "../../../../../../../src/guard";
import { Page } from "../../../../../../../src/page";

const RANGES = [7, 30, 90] as const;
type Range = (typeof RANGES)[number];

const RANGE_LABEL: Record<Range, MessageKey> = {
  7: "analytics.days7",
  30: "analytics.days30",
  90: "analytics.days90"
};

function rangeOf(value: string | undefined): Range {
  const parsed = Number(value);
  return RANGES.find((days) => days === parsed) ?? 30;
}

export default async function AnalyticsPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<{ days?: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const query = await searchParams;
  const days = rangeOf(query.days);
  const { principal, site: found } = await requireSite(accountSlug, siteId);
  if (!can(principal, "analytics.read", { accountId: found.accountId, siteId: found.id })) {
    notFound();
  }
  const db = database();
  const base = "/a/" + accountSlug + "/sites/" + found.id;
  const daily = await db.select().from(analyticsDaily).where(eq(analyticsDaily.siteId, siteId));
  const recent = await db.select().from(analyticsEvent).where(eq(analyticsEvent.siteId, siteId));
  const rows = visitsInRange(
    daily,
    recent.map((event) => ({
      siteId: event.siteId,
      path: event.path,
      referrer: event.referrer,
      visitorHash: event.visitorHash,
      createdAt: event.createdAt
    })),
    new Date(),
    days
  );
  const pageviews = rows.reduce((sum, row) => sum + row.pageviews, 0);
  const visitors = rows.reduce((sum, row) => sum + row.visitors, 0);
  const pages = topPages(rows);
  const series = pageviewsByDay(daily, recent, new Date(), days);
  const peak = Math.max(1, ...series.map((item) => item.pageviews));
  const ranges = (
    <nav className="flex gap-1.5" aria-label={t("analytics.range")}>
      {RANGES.map((item) => (
        <a
          key={item}
          href={`${base}/analytics?days=${item}`}
          aria-current={item === days ? "page" : undefined}
          className={
            item === days
              ? "rounded-full bg-primary px-3 py-1 text-sm font-medium text-primary-foreground"
              : "rounded-full border border-border bg-card px-3 py-1 text-sm text-muted-foreground hover:bg-muted"
          }
        >
          {t(RANGE_LABEL[item])}
        </a>
      ))}
    </nav>
  );
  return (
    <Page>
      <PageHeader
        title={t("analytics.title")}
        description={`Page views on ${found.name} for the selected range.`}
        actions={ranges}
      />
      <StatRow
        items={[
          { label: t("analytics.pageviews"), value: pageviews },
          { label: t("analytics.visitors"), value: visitors }
        ]}
      />
      <p className="-mt-2 text-xs text-muted-foreground">{t("analytics.note")}</p>
      {pages.length === 0 ? (
        <EmptyState
          title={t("analytics.empty")}
          description={t("analytics.emptyBody")}
          action={
            <a href={base} className="text-sm font-medium text-primary">
              {t("analytics.openSite")}
            </a>
          }
        />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Panel title="Page views by day">
            <svg
              className="h-40 w-full"
              role="img"
              aria-label={t("analytics.chart")}
              viewBox="0 0 640 120"
              preserveAspectRatio="none"
            >
              <title>{t("analytics.chart")}</title>
              {series.map((item, index) => {
                const slot = 640 / series.length;
                const barHeight = (item.pageviews / peak) * 112;
                return (
                  <rect
                    key={item.day}
                    x={index * slot + 1}
                    y={116 - barHeight}
                    width={Math.max(slot - 2, 1)}
                    height={barHeight}
                    fill="var(--chart-1)"
                  >
                    <title>
                      {item.day}: {item.pageviews}
                    </title>
                  </rect>
                );
              })}
            </svg>
          </Panel>
          <Panel title={t("analytics.topPages")} flush>
            <Table className="border-0 shadow-none">
              <TableBody>
                {pages.map((page) => (
                  <TableRow key={page.path}>
                    <TableCell className="font-mono text-xs">{page.path}</TableCell>
                    <TableCell className="text-right">{page.pageviews}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        </div>
      )}
    </Page>
  );
}
