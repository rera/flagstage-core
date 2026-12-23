"use server";

import { redirect } from "next/navigation";

import { loadConfig } from "@flagstage/config";
import { can, pluginSecretsKey } from "@flagstage/core";

import { database, requireSite } from "./guard";
import { saveEndpoint, testEndpoint } from "./webhooks";

export async function webhookAction(accountSlug: string, siteId: string, data: FormData) {
  const { principal, site } = await requireSite(accountSlug, siteId);
  if (!can(principal, "form.manage", { accountId: site.accountId, siteId: site.id }))
    redirect("/no-access");
  const base = `/a/${accountSlug}/sites/${siteId}/plugins/webhooks`;
  const id = String(data.get("id") ?? "");
  const back = base + "?edit=" + encodeURIComponent(id || "new");
  const key = pluginSecretsKey(loadConfig());
  if (data.get("intent") === "test") {
    if (!(await testEndpoint(database(), key, siteId, id)))
      redirect(back + "&error=Save+a+signing+secret+first.");
    redirect(back);
  }
  const result = await saveEndpoint(database(), key, siteId, principal.id, data);
  if (result.error !== undefined) redirect(back + "&error=" + encodeURIComponent(result.error));
  redirect(base + "?edit=" + result.id + "&saved=1");
}
