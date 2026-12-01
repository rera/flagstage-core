import { notFound, redirect } from "next/navigation";

import { can } from "@flagstage/core";
import { getPlugin } from "@flagstage/plugins";
import { Alert, Badge, Button, Field, PageHeader, Textarea } from "@flagstage/ui";

import { requireSite } from "../../../../../../../../src/guard";
import { LocalTime } from "../../../../../../../../src/local-time";
import { Page } from "../../../../../../../../src/page";
import {
  clearPluginSecretAction,
  savePluginSettingsAction,
  setPluginSecretAction
} from "../../../../../../../../src/plugin-actions";
import {
  DOMAIN_PLUGIN_IDS,
  loadSitePlugins,
  manageAction,
  readAction
} from "../../../../../../../../src/plugin-config";
import { TagsEditor } from "../../../../../../../../src/tags-editor";

function show(value: unknown, type: string): string {
  if (value === undefined || value === null) return "";
  if (type === "list") return Array.isArray(value) ? value.join("\n") : "";
  if (type === "json") return JSON.stringify(value, null, 2);
  return String(value);
}

/** One line per kind of find, with how many places it was found in. */
function foundDuringImport(
  claims: Array<{ label?: string; evidence?: string; page: string }>
): string[] {
  const groups = new Map<string, { count: number; evidence?: string }>();
  for (const claim of claims) {
    const key = (claim.label ?? "Match").replace(/[-_]+/g, " ");
    const group = groups.get(key) ?? { count: 0, evidence: claim.evidence };
    group.count += 1;
    groups.set(key, group);
  }
  return [...groups.entries()].map(([label, group]) => {
    const name = label.charAt(0).toUpperCase() + label.slice(1);
    if (group.count === 1) return group.evidence ?? `${name} found once.`;
    return `${name}: found in ${group.count} places.`;
  });
}

export default async function PluginPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string; pluginId: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const { accountSlug, siteId, pluginId } = await params;
  const query = await searchParams;
  const { principal, site: found } = await requireSite(accountSlug, siteId);
  const base = `/a/${accountSlug}/sites/${found.id}`;
  if (DOMAIN_PLUGIN_IDS.includes(pluginId)) {
    const tab = pluginId === "redirects" ? "redirects" : "routing";
    redirect(`${base}/settings/domain?tab=${tab}`);
  }
  const { rows } = await loadSitePlugins({ siteId: found.id, base });
  const row = rows.find((item) => item.id === pluginId);
  const plugin = getPlugin(pluginId);
  if (!row || !plugin) notFound();
  const scope = { accountId: found.accountId, siteId: found.id };
  if (!can(principal, readAction(plugin), scope)) notFound();
  const canManage = can(principal, manageAction(plugin), scope);
  return (
    <Page>
      <div>
        <a href={`${base}/plugins`} className="text-sm font-medium text-primary hover:underline">
          <span aria-hidden>← </span>Plugins
        </a>
        <div className="mt-2">
          <PageHeader
            title={row.label}
            description={plugin.hooks.adminPage?.description ?? row.description}
          />
        </div>
      </div>
      {query.error ? <Alert variant="destructive">{query.error}</Alert> : null}
      {query.saved === "secret" ? <Alert>Saved.</Alert> : null}
      {query.saved === "1" ? (
        <Alert>Saved to your draft. Go live to publish the change.</Alert>
      ) : null}
      {row.secrets.length > 0 ? (
        <section className="grid max-w-xl gap-4 rounded-[10px] border border-border bg-card shadow-sm px-5 py-5">
          <div>
            <h2 className="text-base font-semibold">Server-side keys</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              These are stored encrypted for this site and are never shown again or sent to a
              browser.
            </p>
          </div>
          {row.secrets.map((secret) => (
            <div key={secret.name} className="grid gap-2 border-t border-border pt-4">
              <div className="flex items-center gap-2 text-sm font-medium">
                {secret.name}
                <Badge variant={secret.set ? "success" : "warning"}>
                  {secret.set ? "Set" : "Not set"}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">{secret.description}</p>
              {canManage ? (
                <div className="flex flex-wrap items-end gap-3">
                  <form action={setPluginSecretAction} className="flex flex-wrap items-end gap-3">
                    <input type="hidden" name="siteId" value={found.id} />
                    <input type="hidden" name="pluginId" value={row.id} />
                    <input type="hidden" name="name" value={secret.name} />
                    <Field
                      id={`secret-${secret.name}`}
                      name="value"
                      label={secret.set ? "Replace the key" : "Enter the key"}
                      type="password"
                      autoComplete="off"
                    />
                    <Button type="submit" variant="outline">
                      Save key
                    </Button>
                  </form>
                  {secret.set ? (
                    <form action={clearPluginSecretAction}>
                      <input type="hidden" name="siteId" value={found.id} />
                      <input type="hidden" name="pluginId" value={row.id} />
                      <input type="hidden" name="name" value={secret.name} />
                      <Button type="submit" variant="ghost">
                        Clear
                      </Button>
                    </form>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      {row.publish ? (
        <section
          aria-labelledby="publish-status"
          className="grid max-w-xl gap-2 rounded-[10px] border border-border bg-card shadow-sm px-5 py-5"
        >
          <h2 id="publish-status" className="text-base font-semibold">
            Last publish
          </h2>
          {row.publish.last ? (
            <>
              <div className="flex items-center gap-2 text-sm">
                <Badge variant={row.publish.last.ok ? "success" : "warning"}>
                  {row.publish.last.ok ? "Sent" : "Needs attention"}
                </Badge>
                <LocalTime value={row.publish.last.at} />
              </div>
              <p className="text-sm text-muted-foreground">{row.publish.last.summary}</p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Nothing has been sent yet. It runs each time the site goes live.
            </p>
          )}
        </section>
      ) : null}
      <form
        action={savePluginSettingsAction}
        className="grid max-w-xl gap-4 rounded-[10px] border border-border bg-card shadow-sm px-5 py-5"
      >
        <input type="hidden" name="siteId" value={found.id} />
        <input type="hidden" name="pluginId" value={row.id} />
        <label className="flex items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={row.enabled}
            disabled={!canManage}
            className="size-4"
          />
          Turn on {row.label}
          <Badge variant={row.enabled ? "success" : "default"}>{row.enabled ? "On" : "Off"}</Badge>
        </label>
        {row.fields.length === 0 ? (
          <p className="text-sm text-muted-foreground">{row.label} has no settings.</p>
        ) : null}
        {row.fields.map((field) => {
          const name = `setting:${field.name}`;
          const value = row.settings[field.name] ?? field.defaultValue;
          if (row.id === "tags" && field.name === "customTags") {
            return (
              <TagsEditor
                key={field.name}
                name={name}
                tags={Array.isArray(value) ? value : []}
                disabled={!canManage}
              />
            );
          }
          if (field.type === "boolean") {
            return (
              <label key={field.name} className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  name={name}
                  defaultChecked={value === true}
                  disabled={!canManage}
                  className="size-4"
                />
                <span>
                  {field.label}
                  {field.help ? (
                    <span className="block text-xs text-muted-foreground">{field.help}</span>
                  ) : null}
                </span>
              </label>
            );
          }
          if (field.type === "choice") {
            return (
              <Field key={field.name} id={name} label={field.label} hint={field.help}>
                <select
                  id={name}
                  name={name}
                  defaultValue={show(value, field.type)}
                  disabled={!canManage}
                  className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
                >
                  {(field.choices ?? []).map((choice) => (
                    <option key={choice} value={choice}>
                      {choice}
                    </option>
                  ))}
                </select>
              </Field>
            );
          }
          if (field.type === "list" || field.type === "json") {
            return (
              <Field
                key={field.name}
                id={name}
                label={field.label}
                hint={field.type === "list" ? field.help || "One per line." : field.help || "JSON."}
              >
                <Textarea
                  id={name}
                  name={name}
                  defaultValue={show(value, field.type)}
                  disabled={!canManage}
                  className={field.type === "json" ? "font-mono text-xs" : undefined}
                />
              </Field>
            );
          }
          return (
            <Field
              key={field.name}
              id={name}
              name={name}
              label={field.label}
              hint={field.help}
              type={field.type === "number" ? "number" : "text"}
              autoComplete="off"
              defaultValue={show(value, field.type)}
              disabled={!canManage}
            />
          );
        })}
        {canManage ? (
          <div>
            <Button type="submit">Save</Button>
          </div>
        ) : null}
      </form>
      {row.claims.length > 0 ? (
        <section className="max-w-xl">
          <h2 className="text-base font-semibold">Found during import</h2>
          <ul className="mt-2 grid gap-2 text-sm text-muted-foreground">
            {foundDuringImport(row.claims).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </Page>
  );
}
