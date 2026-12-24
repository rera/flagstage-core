import { Alert, Badge, EmptyState, PageHeader, Panel, t } from "@flagstage/ui";
import { can } from "@flagstage/core";
import { site, siteDomain, snapshot } from "@flagstage/db";
import { failStalePublishRuns } from "@flagstage/publish";
import { eq, inArray } from "drizzle-orm";

import { database, requireAccountScope } from "../../../../../src/guard";
import { Hostname } from "../../../../../src/hostname";
import { LocalTime } from "../../../../../src/local-time";
import { NewSiteDialog } from "../../../../../src/new-site-dialog";
import { ownerChoices } from "../../../../../src/roster";
import { Page } from "../../../../../src/page";
import { liveHost } from "../../../../../src/site-host";

function statusLabel(status: string) {
  if (status === "live") return "Live";
  if (status === "importing") return "Importing";
  if (status === "publishing") return "Publishing";
  if (status === "preview") return "Draft";
  if (status === "failed") return "Didn't finish";
  return status;
}

export default async function AccountSitesPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { accountSlug } = await params;
  const { principal, account: found } = await requireAccountScope(accountSlug);
  const query = await searchParams;
  const db = database();
  await failStalePublishRuns(db);
  const sites = (await db.select().from(site).where(eq(site.accountId, found.id))).filter((row) =>
    can(principal, "site.read", { accountId: found.id, siteId: row.id })
  );
  const canCreate = can(principal, "site.manage", { accountId: found.id });
  const people = canCreate ? await ownerChoices(db, found.id, principal) : [];
  const currentIds = sites
    .map((row) => row.currentSnapshotId)
    .filter((id): id is string => Boolean(id));
  const published =
    currentIds.length === 0
      ? []
      : await db.select().from(snapshot).where(inArray(snapshot.id, currentIds));
  const publishedAt = new Map(published.map((row) => [row.id, row.createdAt]));
  const domains =
    sites.length === 0
      ? []
      : await db
          .select()
          .from(siteDomain)
          .where(
            inArray(
              siteDomain.siteId,
              sites.map((row) => row.id)
            )
          );
  return (
    <Page>
      <PageHeader
        title={t("sites.title")}
        description="Sites in this account."
        actions={
          canCreate ? (
            <NewSiteDialog accounts={[{ id: found.id, name: found.name }]} people={people} />
          ) : undefined
        }
      />
      {query.error ? <Alert variant="destructive">{t("sites.failed")}</Alert> : null}
      {sites.length === 0 ? (
        <EmptyState
          title={t("sites.none")}
          description={
            canCreate ? t("sites.lead") : "Sites imported for this account show up here."
          }
        />
      ) : (
        <Panel flush>
          <div
            aria-hidden
            className="hidden border-b border-border px-4 py-2 text-xs font-medium text-muted-foreground lg:grid lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.95fr)_minmax(0,1.15fr)_minmax(0,1.2fr)] lg:gap-x-4"
          >
            <span>Site</span>
            <span>Status</span>
            <span>Address</span>
            <span>Published</span>
          </div>
          <ul className="divide-y divide-border">
            {sites.map((row) => {
              const domain =
                domains.find((item) => item.siteId === row.id)?.hostname ?? liveHost(row.slug);
              const when = row.currentSnapshotId
                ? publishedAt.get(row.currentSnapshotId)
                : undefined;
              return (
                <li key={row.id}>
                  <a
                    href={`/a/${found.slug}/sites/${row.id}`}
                    className="grid min-w-0 grid-cols-1 gap-1.5 px-4 py-3 hover:bg-muted/60 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.95fr)_minmax(0,1.15fr)_minmax(0,1.2fr)] lg:items-center lg:gap-x-4"
                  >
                    <span className="min-w-0 truncate text-sm font-semibold" title={row.name}>
                      {row.name}
                    </span>
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge variant={row.status === "live" ? "success" : "default"}>
                        {statusLabel(row.status)}
                      </Badge>
                      {row.draftSnapshotId && row.draftSnapshotId !== row.currentSnapshotId ? (
                        <Badge variant="warning">Draft waiting</Badge>
                      ) : null}
                    </span>
                    <Hostname
                      value={domain}
                      truncate
                      className="font-mono text-xs text-muted-foreground"
                    />
                    <span className="min-w-0 text-sm text-muted-foreground">
                      {when ? (
                        <>
                          Published <LocalTime value={when.toISOString()} />
                        </>
                      ) : (
                        "Not published"
                      )}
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
