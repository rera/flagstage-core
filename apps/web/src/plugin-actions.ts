"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";

import { loadConfig } from "@flagstage/config";
import {
  can,
  clearPluginSecret,
  pluginSecretsKey,
  setPluginSecret,
  type Principal
} from "@flagstage/core";
import { account, site } from "@flagstage/db";
import { describeSettings, getPlugin, settingsFromForm } from "@flagstage/plugins";
import { ensurePlugins } from "@flagstage/publish";

import { database, requirePrincipal } from "./guard";
import { manageAction, updatePluginConfig } from "./plugin-config";
import { declaresPluginSecret, submittedPluginSecret } from "./plugin-secret-input";

async function target(formData: FormData) {
  const principal = await requirePrincipal();
  const siteId = String(formData.get("siteId") ?? "");
  const pluginId = String(formData.get("pluginId") ?? "");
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
  const base = `/a/${slug}/sites/${found.id}/plugins`;
  const back = String(formData.get("back") ?? "") === "list" ? base : `${base}/${pluginId}`;
  return { principal, found, pluginId, base, back };
}

function withNotice(path: string, key: "error" | "saved", value: string): string {
  return `${path}?${key}=${encodeURIComponent(value)}`;
}

export async function setPluginEnabledAction(formData: FormData) {
  const { principal, found, pluginId, back } = await target(formData);
  const result = await updatePluginConfig({
    principal,
    siteId: found.id,
    pluginId,
    enabled: formData.get("enabled") === "on"
  });
  if (result === "ok") redirect(withNotice(back, "saved", "1"));
  redirect(
    withNotice(
      back,
      "error",
      typeof result === "string" ? "That plugin could not be changed." : result.error
    )
  );
}

export async function savePluginSettingsAction(formData: FormData) {
  const { principal, found, pluginId, back } = await target(formData);
  await ensurePlugins();
  const plugin = getPlugin(pluginId);
  if (!plugin) redirect(withNotice(back, "error", "That plugin is not installed."));
  let settings: Record<string, unknown>;
  try {
    settings = settingsFromForm(describeSettings(plugin.settings), formData);
  } catch (error) {
    redirect(
      withNotice(back, "error", error instanceof Error ? error.message : "Check the settings.")
    );
  }
  const result = await updatePluginConfig({
    principal,
    siteId: found.id,
    pluginId,
    enabled: formData.get("enabled") === "on",
    settings
  });
  if (result === "ok") redirect(withNotice(back, "saved", "1"));
  redirect(
    withNotice(
      back,
      "error",
      typeof result === "string" ? "That plugin could not be changed." : result.error
    )
  );
}

async function secretTarget(formData: FormData) {
  const { principal, found, pluginId, back } = await target(formData);
  await ensurePlugins();
  const plugin = getPlugin(pluginId);
  const name = String(formData.get("name") ?? "");
  if (!plugin || !declaresPluginSecret(plugin.secrets, name))
    redirect(withNotice(back, "error", "That secret is not part of this plugin."));
  if (
    !can(principal as Principal, manageAction(plugin), {
      accountId: found.accountId,
      siteId: found.id
    })
  ) {
    redirect(withNotice(back, "error", "You cannot change this plugin."));
  }
  return { principal, found, pluginId, name, back };
}

export async function setPluginSecretAction(formData: FormData) {
  const { principal, found, pluginId, name, back } = await secretTarget(formData);
  const value = submittedPluginSecret(formData);
  if (!value) redirect(withNotice(back, "error", "Enter a value, or use Clear."));
  await setPluginSecret(database(), pluginSecretsKey(loadConfig()), {
    siteId: found.id,
    pluginId,
    name,
    value,
    userId: principal.id
  });
  redirect(withNotice(back, "saved", "secret"));
}

export async function clearPluginSecretAction(formData: FormData) {
  const { found, pluginId, name, back } = await secretTarget(formData);
  await clearPluginSecret(database(), { siteId: found.id, pluginId, name });
  redirect(withNotice(back, "saved", "secret"));
}
