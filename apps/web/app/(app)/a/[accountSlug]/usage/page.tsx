import { notFound } from "next/navigation";
import { eq, inArray } from "drizzle-orm";

import { can } from "@flagstage/core";
import { changeRequest, site } from "@flagstage/db";
import {
  Button,
  Field,
  PageHeader,
  Panel,
  StatRow,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@flagstage/ui";

import { setBudgetAction } from "../../../../../src/actions";
import { database, requireAccount } from "../../../../../src/guard";
import { LocalTime } from "../../../../../src/local-time";
import { formatUsd } from "../../../../../src/money";
import { Page } from "../../../../../src/page";
import { monthKey } from "../../../../../src/time";

export default async function AccountUsagePage({
  params
}: {
  params: Promise<{ accountSlug: string }>;
}) {
  const { accountSlug } = await params;
  const { principal, account: found } = await requireAccount(accountSlug);
  if (!can(principal, "org.manage")) notFound();
  const db = database();
  const sites = await db.select().from(site).where(eq(site.accountId, found.id));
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
  const zoneOf = new Map(sites.map((item) => [item.id, item.timeZone || "UTC"]));
  const monthEdits = edits
    .filter((entry) => {
      const zone = zoneOf.get(entry.siteId) || "UTC";
      return monthKey(entry.createdAt, zone) === monthKey(now, zone);
    })
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  const spentAmount = monthEdits.reduce((sum, entry) => {
    const usage = entry.usage as { estimatedUsd?: number } | null;
    return sum + (usage?.estimatedUsd ?? 0);
  }, 0);
  const spent = formatUsd(spentAmount);
  const canBudget = can(principal, "org.manage");
  const budget = found.monthlyBudgetUsd;
  return (
    <Page>
      <PageHeader
        title="Usage"
        description="Estimated model cost for this account, against the monthly budget."
      />
      <StatRow
        items={[
          {
            label: "Estimated this month",
            value: <span title={spent.title}>{spent.text}</span>,
            hint: `${monthEdits.length} ${monthEdits.length === 1 ? "edit" : "edits"}`
          },
          {
            label: "Monthly budget",
            value: budget == null ? "Not set" : `$${budget}`,
            hint:
              budget != null && budget > 0
                ? `${Math.min(100, Math.round((spentAmount / budget) * 100))}% used`
                : undefined
          }
        ]}
      />
      <Panel title="Budget" description="Compare this month's estimate against a limit.">
        <div className="space-y-4">
          {budget != null && budget > 0 ? (
            <div
              className="h-2 overflow-hidden rounded-full bg-muted"
              role="meter"
              aria-label="Monthly budget"
              aria-valuemin={0}
              aria-valuemax={budget}
              aria-valuenow={Math.min(budget, spentAmount)}
            >
              <div
                className="h-full bg-primary"
                style={{
                  width:
                    spentAmount > 0
                      ? `max(0.75rem, ${Math.min(100, (spentAmount / budget) * 100)}%)`
                      : "0%"
                }}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No budget yet. An admin can set one to compare this month&apos;s estimate.
            </p>
          )}
          {canBudget ? (
            <form action={setBudgetAction} className="flex items-end gap-2">
              <input type="hidden" name="accountId" value={found.id} />
              <input type="hidden" name="next" value={`/a/${found.slug}/usage`} />
              <Field
                label="Budget (USD)"
                name="monthlyBudgetUsd"
                type="number"
                min="0"
                step="1"
                defaultValue={budget ?? ""}
                className="w-28"
              />
              <Button type="submit" variant="outline">
                Save
              </Button>
            </form>
          ) : null}
        </div>
      </Panel>
      <Panel title="Edits this month" flush>
        {monthEdits.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-muted-foreground">No edits yet this month.</p>
        ) : (
          <Table bare>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Site</TableHead>
                <TableHead>Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {monthEdits.map((entry) => {
                const usage = entry.usage as { estimatedUsd?: number } | null;
                const cost = formatUsd(usage?.estimatedUsd ?? 0);
                const owner = sites.find((item) => item.id === entry.siteId);
                return (
                  <TableRow key={entry.id}>
                    <TableCell className="text-muted-foreground">
                      <LocalTime value={entry.createdAt.toISOString()} />
                    </TableCell>
                    <TableCell>{owner?.name}</TableCell>
                    <TableCell title={cost.title}>{cost.text}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Panel>
    </Page>
  );
}
