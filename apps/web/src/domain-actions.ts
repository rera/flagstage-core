"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";

import { loadConfig } from "@flagstage/config";
import { can } from "@flagstage/core";
import { account, site } from "@flagstage/db";
import {
  ORIGIN_ROUTES_PLUGIN_ID,
  REDIRECTS_PLUGIN_ID,
  addRedirect,
  addRedirects,
  addRoute,
  readRedirectLines,
  readRoutes,
  removeRedirect,
  removeRoute,
  replaceRedirect,
  setRouteEnabled,
  updateRoute,
  withRoutes,
  type OriginRoute
} from "@flagstage/plugins";
import { ensurePlugins } from "@flagstage/publish";
import { t } from "@flagstage/ui";

import { database, requirePrincipal } from "./guard";
import { readDraftPluginsFile, updatePluginConfig } from "./plugin-config";
import { publishDraftFor } from "./publish-draft";

type Tab = "routing" | "redirects";

async function target(formData: FormData) {
  const principal = await requirePrincipal();
  const siteId = String(formData.get("siteId") ?? "");
  const rows = await database().select().from(site).where(eq(site.id, siteId)).limit(1);
  const found = rows[0];
  if (!found) redirect("/no-access");
  const accounts = await database()
    .select()
    .from(account)
    .where(eq(account.id, found.accountId))
    .limit(1);
  const slug = accounts[0]?.slug;
  if (!slug) redirect("/no-access");
  const raw = String(formData.get("tab") ?? "");
  const tab: Tab = raw === "redirects" ? "redirects" : "routing";
  const base = `/a/${slug}/sites/${found.id}/settings/domain`;
  const host = String(formData.get("host") ?? "");
  const keep = host ? `&host=${encodeURIComponent(host)}` : "";
  const back = (key: "saved" | "error", value: string, retry?: Record<string, string>) =>
    `${base}?tab=${tab}${keep}&${key}=${encodeURIComponent(value)}${retry ? `&${new URLSearchParams(retry)}` : ""}`;
  if (!can(principal, "site.domains", { accountId: found.accountId, siteId: found.id })) {
    redirect(back("error", "Only a site owner or an account admin can change this."));
  }
  return { principal, found, tab, back };
}

/** Whether the live host is CloudFront, which applies fewer redirect patterns than the other hosts. */
function edgeLimited(): boolean {
  return loadConfig().HOSTMAP_DRIVER === "cloudfront-kvs";
}

async function change(
  formData: FormData,
  pluginId: string,
  edit: (settings: Record<string, unknown>) => Record<string, unknown> | string,
  retry?: Record<string, string>
) {
  const { principal, found, back } = await target(formData);
  await ensurePlugins();
  const draft = await readDraftPluginsFile(found.id);
  const next = edit({ ...draft.plugins[pluginId]?.settings });
  if (typeof next === "string") redirect(back("error", next, retry));
  const result = await updatePluginConfig({
    principal,
    siteId: found.id,
    pluginId,
    enabled: true,
    settings: next
  });
  if (result === "ok") redirect(back("saved", "1"));
  redirect(back("error", typeof result === "string" ? "That could not be changed." : result.error));
}

const text = (formData: FormData, name: string) => String(formData.get(name) ?? "");

/** What a person typed, sent back with an error so the form is not emptied. */
function typed(formData: FormData, names: string[], extra: Record<string, string>) {
  return Object.fromEntries([
    ...names.map((name) => [name, text(formData, name)]),
    ...Object.entries(extra)
  ]);
}

function routeChange(
  formData: FormData,
  run: (routes: OriginRoute[]) => OriginRoute[] | string,
  retry?: Record<string, string>
): Promise<void> {
  return change(
    formData,
    ORIGIN_ROUTES_PLUGIN_ID,
    (settings) => {
      const next = run(readRoutes(settings));
      return typeof next === "string" ? next : withRoutes(settings, next);
    },
    retry
  );
}

function redirectChange(
  formData: FormData,
  run: (lines: string[]) => string[] | string,
  retry?: Record<string, string>
): Promise<void> {
  return change(
    formData,
    REDIRECTS_PLUGIN_ID,
    (settings) => {
      const next = run(readRedirectLines(settings));
      return typeof next === "string" ? next : { ...settings, rules: next };
    },
    retry
  );
}

export async function addRouteAction(formData: FormData) {
  await routeChange(
    formData,
    (routes) =>
      addRoute(routes, { path: text(formData, "path"), origin: text(formData, "origin") }),
    typed(formData, ["path", "origin"], { add: "1" })
  );
}

export async function updateRouteAction(formData: FormData) {
  await routeChange(
    formData,
    (routes) =>
      updateRoute(routes, text(formData, "was"), {
        path: text(formData, "path"),
        origin: text(formData, "origin")
      }),
    typed(formData, ["path", "origin"], { edit: text(formData, "was") })
  );
}

export async function toggleRouteAction(formData: FormData) {
  await routeChange(formData, (routes) =>
    setRouteEnabled(routes, text(formData, "path"), text(formData, "enabled") === "on")
  );
}

export async function deleteRouteAction(formData: FormData) {
  await routeChange(formData, (routes) => removeRoute(routes, text(formData, "path")));
}

function redirectInput(formData: FormData) {
  return {
    from: text(formData, "from"),
    to: text(formData, "to"),
    status: Number(text(formData, "status") || 301)
  };
}

export async function addRedirectAction(formData: FormData) {
  await redirectChange(
    formData,
    (lines) => addRedirect(lines, redirectInput(formData), { edge: edgeLimited() }),
    typed(formData, ["from", "to", "status"], { add: "1" })
  );
}

export async function updateRedirectAction(formData: FormData) {
  await redirectChange(
    formData,
    (lines) =>
      replaceRedirect(lines, text(formData, "line"), redirectInput(formData), {
        edge: edgeLimited()
      }),
    typed(formData, ["from", "to", "status"], { edit: text(formData, "line") })
  );
}

export async function deleteRedirectAction(formData: FormData) {
  await redirectChange(formData, (lines) => removeRedirect(lines, text(formData, "line")));
}

export async function importRedirectsAction(formData: FormData) {
  await redirectChange(formData, (lines) =>
    addRedirects(lines, text(formData, "rules").split(/\r?\n/), { edge: edgeLimited() })
  );
}

export async function saveRedirectOptionsAction(formData: FormData) {
  await change(formData, REDIRECTS_PLUGIN_ID, (settings) => ({
    ...settings,
    keepQuery: formData.get("keepQuery") === "on",
    slugChanges: formData.get("slugChanges") === "on",
    errorPages: formData.get("errorPages") === "on"
  }));
}

/** Turn a built-in plugin back on, when its saved rules were switched off before they moved to this page. */
export async function turnOnDomainPluginAction(formData: FormData) {
  const pluginId = text(formData, "pluginId");
  if (pluginId !== REDIRECTS_PLUGIN_ID && pluginId !== ORIGIN_ROUTES_PLUGIN_ID) {
    redirect("/no-access");
  }
  await change(formData, pluginId, (settings) => settings);
}

/**
 * Deploy what is pending. The change is already in the draft, so applying goes
 * live with the draft the way Go live does, and a rollback is a restore.
 */
export async function applyDomainChangesAction(formData: FormData) {
  const { principal, found, back } = await target(formData);
  const current = await database().select().from(site).where(eq(site.id, found.id)).limit(1);
  const snapshotId = current[0]?.draftSnapshotId;
  if (!snapshotId) redirect(back("error", "Nothing is waiting to go live."));
  let result: Awaited<ReturnType<typeof publishDraftFor>>;
  try {
    result = await publishDraftFor({ principal, siteId: found.id, snapshotId });
  } catch (error) {
    redirect(
      back("error", error instanceof Error ? error.message : "The changes could not be applied.")
    );
  }
  if (result === "denied") redirect(back("error", "You cannot publish this site."));
  if (result === "busy") redirect(back("error", t("publish.busy")));
  if (result === "failed") {
    redirect(back("error", "The site changed while you were applying. Reload and try again."));
  }
  redirect(back("saved", "applied"));
}
