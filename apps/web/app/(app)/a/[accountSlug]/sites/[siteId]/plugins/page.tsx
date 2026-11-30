import { can } from "@flagstage/core";
import { getPlugin } from "@flagstage/plugins";
import { Alert, Badge, Button, PageHeader, Panel } from "@flagstage/ui";

import { requireSite } from "../../../../../../../src/guard";
import { Page } from "../../../../../../../src/page";
import { setPluginEnabledAction } from "../../../../../../../src/plugin-actions";
import {
  DOMAIN_PLUGIN_IDS,
  loadSitePlugins,
  manageAction
} from "../../../../../../../src/plugin-config";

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
  const { rows: all } = await loadSitePlugins({ siteId: found.id, base });
  const rows = all.filter((row) => !DOMAIN_PLUGIN_IDS.includes(row.id));
  return (
    <Page>
      <PageHeader title="Plugins" description={`Installed plugins on ${found.name}.`} />
      {query.error ? <Alert variant="destructive">{query.error}</Alert> : null}
      {query.saved ? <Alert>Saved to your draft. Go live to publish the change.</Alert> : null}
      <Panel flush>
        <ul className="divide-y divide-border">
          {rows.map((row) => {
            const plugin = getPlugin(row.id);
            const canManage = plugin
              ? can(principal, manageAction(plugin), {
                  accountId: found.accountId,
                  siteId: found.id
                })
              : false;
            const href = row.customHref ?? `${base}/plugins/${row.id}`;
            return (
              <li key={row.id} className="flex items-center gap-3 pr-4 hover:bg-muted/50">
                <a
                  href={href}
                  className="flex min-w-0 flex-1 items-center justify-between gap-4 py-3 pl-4"
                >
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{row.label}</span>
                      <Badge variant={row.enabled ? "success" : "default"}>
                        {row.enabled ? "On" : "Off"}
                      </Badge>
                    </span>
                    <span className="mt-0.5 block max-w-3xl text-sm leading-relaxed text-muted-foreground">
                      {row.description || `${row.label} plugin.`}
                    </span>
                    {row.claims.length > 0 ? (
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        Set up during import: found {row.claims.length}{" "}
                        {row.claims.length === 1 ? "match" : "matches"}.
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-sm font-medium text-primary">Open</span>
                </a>
                {canManage ? (
                  <form action={setPluginEnabledAction}>
                    <input type="hidden" name="siteId" value={found.id} />
                    <input type="hidden" name="pluginId" value={row.id} />
                    <input type="hidden" name="back" value="list" />
                    {row.enabled ? null : <input type="hidden" name="enabled" value="on" />}
                    <Button type="submit" variant="outline" size="sm" className="w-20">
                      {row.enabled ? "Turn off" : "Turn on"}
                    </Button>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Panel>
    </Page>
  );
}
