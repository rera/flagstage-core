import { can } from "@flagstage/core";
import { getPlugin } from "@flagstage/plugins";
import { Alert, Badge, Button, PageHeader } from "@flagstage/ui";

import { requireSite } from "../../../../../../../src/guard";
import { Page } from "../../../../../../../src/page";
import { setPluginEnabledAction } from "../../../../../../../src/plugin-actions";
import { loadSitePlugins, manageAction } from "../../../../../../../src/plugin-config";
import { SiteIdentity } from "../../../../../../../src/site-nav";

export default async function SitePluginsPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const query = await searchParams;
  const { principal, site: found } = await requireSite(accountSlug, siteId);
  const base = `/a/${accountSlug}/sites/${found.id}`;
  const { rows } = await loadSitePlugins({ siteId: found.id, base });
  return (
    <Page>
      <SiteIdentity name={found.name} status={found.status} host={`${found.slug}.localhost`} />
      <PageHeader level={2} title="Plugins" description={`Installed plugins on ${found.name}.`} />
      {query.error ? <Alert variant="destructive">{query.error}</Alert> : null}
      {query.saved ? (
        <Alert>Saved to your draft. Go live to publish the change.</Alert>
      ) : null}
      <ul className="grid gap-3">
        {rows.map((row) => {
          const plugin = getPlugin(row.id);
          const canManage = plugin
            ? can(principal, manageAction(plugin), { accountId: found.accountId, siteId: found.id })
            : false;
          const href = row.customHref ?? `${base}/plugins/${row.id}`;
          return (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card px-5 py-4"
            >
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  <a href={href} className="font-semibold hover:underline">
                    {row.label}
                  </a>
                  <Badge variant={row.enabled ? "success" : "default"}>
                    {row.enabled ? "On" : "Off"}
                  </Badge>
                </span>
                <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">
                  {row.description || `${row.label} plugin.`}
                </span>
                {row.claims.length > 0 ? (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Set up during import: found {row.claims.length}{" "}
                    {row.claims.length === 1 ? "match" : "matches"}.
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-3">
                {canManage ? (
                  <form action={setPluginEnabledAction}>
                    <input type="hidden" name="siteId" value={found.id} />
                    <input type="hidden" name="pluginId" value={row.id} />
                    <input type="hidden" name="back" value="list" />
                    {row.enabled ? null : <input type="hidden" name="enabled" value="on" />}
                    <Button type="submit" variant="outline" size="sm">
                      {row.enabled ? "Turn off" : "Turn on"}
                    </Button>
                  </form>
                ) : null}
                <a href={href} className="text-sm font-medium text-primary">
                  Open
                </a>
              </span>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
