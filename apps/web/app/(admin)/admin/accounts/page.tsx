import { can } from "@flagstage/core";
import { account, changeRequest, membership, site } from "@flagstage/db";
import { EmptyState, PageHeader, Panel, t } from "@flagstage/ui";
import { inArray } from "drizzle-orm";

import { database, requirePrincipal } from "../../../../src/guard";
import { formatUsd } from "../../../../src/money";
import { NewAccountDialog } from "../../../../src/new-account-dialog";
import { Page } from "../../../../src/page";
import { monthKey } from "../../../../src/time";

export default async function AdminAccountsPage() {
  const principal = await requirePrincipal();
  if (!can(principal, "org.manage")) return null;
  const db = database();
  const rows = await db.select().from(account);
  const ids = rows.map((row) => row.id);
  const sites =
    ids.length === 0 ? [] : await db.select().from(site).where(inArray(site.accountId, ids));
  const members =
    ids.length === 0
      ? []
      : await db.select().from(membership).where(inArray(membership.accountId, ids));
  const edits =
    sites.length === 0
      ? []
      : await db
          .select()
          .from(changeRequest)
          .where(
            inArray(
              changeRequest.siteId,
              sites.map((item) => item.id)
            )
          );
  const now = new Date();
  const ordered = [...rows].sort((left, right) => left.name.localeCompare(right.name));
  return (
    <Page>
      <PageHeader
        title={t("accounts.title")}
        description={rows.length === 0 ? t("accounts.empty") : "Every account on this install."}
        actions={<NewAccountDialog />}
      />
      {ordered.length === 0 ? (
        <EmptyState title={t("accounts.none")} description={t("accounts.empty")} />
      ) : (
        <Panel flush>
          <div
            aria-hidden
            className="hidden border-b border-border px-4 py-2 text-xs font-medium text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] sm:gap-4"
          >
            <span>Account</span>
            <span>Sites</span>
            <span>People</span>
            <span>This month</span>
          </div>
          <ul className="divide-y divide-border">
            {ordered.map((row) => {
              const owned = sites.filter((item) => item.accountId === row.id);
              const people = members.filter((item) => item.accountId === row.id).length;
              const cost = formatUsd(
                edits.reduce((sum, entry) => {
                  const owner = owned.find((item) => item.id === entry.siteId);
                  if (!owner) return sum;
                  const zone = owner.timeZone || "UTC";
                  if (monthKey(entry.createdAt, zone) !== monthKey(now, zone)) return sum;
                  const usage = entry.usage as { estimatedUsd?: number } | null;
                  return sum + (usage?.estimatedUsd ?? 0);
                }, 0)
              );
              return (
                <li key={row.id}>
                  <a
                    href={`/a/${row.slug}`}
                    className="grid gap-1 px-4 py-3 hover:bg-muted/60 sm:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] sm:items-center sm:gap-4"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">{row.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">{row.slug}</span>
                    </span>
                    <span className="text-sm tabular-nums">
                      <span className="text-muted-foreground sm:sr-only">Sites </span>
                      {owned.length}
                    </span>
                    <span className="text-sm tabular-nums">
                      <span className="text-muted-foreground sm:sr-only">People </span>
                      {people}
                    </span>
                    <span className="text-sm tabular-nums" title={cost.title}>
                      <span className="text-muted-foreground sm:sr-only">This month </span>
                      {cost.text}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
    </Page>
  );
}
