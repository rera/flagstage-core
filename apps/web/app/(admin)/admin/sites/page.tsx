import { Badge, EmptyState, PageHeader, Panel } from "@flagstage/ui";
import { account, site } from "@flagstage/db";
import { failStalePublishRuns } from "@flagstage/publish";

import { database } from "../../../../src/guard";
import { Page } from "../../../../src/page";

function statusLabel(status: string) {
  if (status === "live") return "Live";
  if (status === "importing") return "Importing";
  if (status === "publishing") return "Publishing";
  if (status === "preview") return "Draft";
  if (status === "failed") return "Didn't finish";
  return status;
}

export default async function AdminSitesPage() {
  const db = database();
  await failStalePublishRuns(db);
  const sites = await db.select().from(site);
  const accounts = await db.select().from(account);
  const byId = new Map(accounts.map((row) => [row.id, row]));
  const ordered = [...sites].sort((left, right) => left.name.localeCompare(right.name));
  return (
    <Page>
      <PageHeader title="Sites" description="Every site, across accounts." />
      {ordered.length === 0 ? (
        <EmptyState title="No sites yet" description="Imported sites show up here." />
      ) : (
        <Panel flush>
          <ul className="divide-y divide-border">
            {ordered.map((row) => {
              const owner = byId.get(row.accountId);
              if (!owner) return null;
              return (
                <li key={row.id}>
                  <a
                    href={`/a/${owner.slug}/sites/${row.id}`}
                    className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-muted/60"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">{row.name}</span>
                      <span className="text-sm text-muted-foreground">{owner.name}</span>
                    </span>
                    <Badge variant={row.status === "live" ? "success" : "default"}>
                      {statusLabel(row.status)}
                    </Badge>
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
