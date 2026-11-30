import {
  Alert,
  EmptyState,
  Panel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  t
} from "@flagstage/ui";
import { account, changeRequest, site } from "@flagstage/db";

import { AdminPage } from "../../../../src/admin-page";
import { database } from "../../../../src/guard";
import { LocalTime } from "../../../../src/local-time";
import { formatUsd } from "../../../../src/money";
import { monthKey } from "../../../../src/time";

export default async function UsagePage() {
  const db = database();
  const accounts = await db.select().from(account);
  const sites = await db.select().from(site);
  const edits = await db.select().from(changeRequest);
  const now = new Date();
  const zoneOf = new Map(sites.map((item) => [item.id, item.timeZone || "UTC"]));
  const monthEdits = edits.filter((entry) => {
    const zone = zoneOf.get(entry.siteId) || "UTC";
    return monthKey(entry.createdAt, zone) === monthKey(now, zone);
  });
  const spent = formatUsd(
    monthEdits.reduce((sum, entry) => {
      const usage = entry.usage as { estimatedUsd?: number } | null;
      return sum + (usage?.estimatedUsd ?? 0);
    }, 0)
  );
  return (
    <AdminPage
      title="Usage"
      description="Estimated model cost for every account. Set a budget on the account's Usage page."
      stats={[
        { label: "Edits this month", value: String(monthEdits.length) },
        { label: "Estimated cost", value: spent.text, title: spent.title }
      ]}
    >
      {accounts.length === 0 ? (
        <EmptyState
          title="No accounts yet"
          description="Budgets and edit costs show up after an account exists."
        />
      ) : (
        accounts.map((item) => {
          const owned = sites.filter((entry) => entry.accountId === item.id);
          const rows = edits
            .filter((entry) => owned.some((ownedSite) => ownedSite.id === entry.siteId))
            .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
          const accountSpent = rows.reduce((sum, entry) => {
            const zone = zoneOf.get(entry.siteId) || "UTC";
            if (monthKey(entry.createdAt, zone) !== monthKey(now, zone)) return sum;
            const usage = entry.usage as { estimatedUsd?: number } | null;
            return sum + (usage?.estimatedUsd ?? 0);
          }, 0);
          const over = item.monthlyBudgetUsd != null && accountSpent >= item.monthlyBudgetUsd;
          return (
            <Panel
              key={item.id}
              title={
                <a href={`/a/${item.slug}/usage`} className="hover:underline">
                  {item.name}
                </a>
              }
              action={
                <a href={`/a/${item.slug}/usage`} className="font-medium text-primary">
                  Usage
                </a>
              }
              flush
            >
              {over ? (
                <div className="px-4 pb-3">
                  <Alert variant="destructive">{t("usage.over")}</Alert>
                </div>
              ) : null}
              {rows.length === 0 ? (
                <p className="px-4 pb-4 text-sm text-muted-foreground">
                  No edits yet. Chat edits and scheduled publishes show up in this log.
                </p>
              ) : (
                <Table bare>
                  <TableHeader>
                    <TableRow>
                      <TableHead>When</TableHead>
                      <TableHead>Site</TableHead>
                      <TableHead>In</TableHead>
                      <TableHead>Out</TableHead>
                      <TableHead>Cost</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((entry) => {
                      const usage = entry.usage as {
                        inputTokens?: number;
                        outputTokens?: number;
                        estimatedUsd?: number;
                      } | null;
                      const owner = owned.find((ownedSite) => ownedSite.id === entry.siteId);
                      const cost = formatUsd(usage?.estimatedUsd ?? 0);
                      return (
                        <TableRow key={entry.id}>
                          <TableCell className="text-muted-foreground">
                            <LocalTime value={entry.createdAt.toISOString()} />
                          </TableCell>
                          <TableCell>{owner?.name}</TableCell>
                          <TableCell className="font-mono text-xs">
                            {usage?.inputTokens ?? 0}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {usage?.outputTokens ?? 0}
                          </TableCell>
                          <TableCell className="text-xs tabular-nums" title={cost.title}>
                            {cost.text}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </Panel>
          );
        })
      )}
    </AdminPage>
  );
}
