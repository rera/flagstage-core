import { eq } from "drizzle-orm";

import { commitSiteFiles, readSiteFiles } from "@flagstage/agent";
import { loadConfig } from "@flagstage/config";
import { ACTIONS, can, pluginSecretNames, type Action, type Principal } from "@flagstage/core";
import { site, snapshot } from "@flagstage/db";
import {
  DISCOVERY_PATH,
  ORIGIN_ROUTES_PLUGIN_ID,
  PLUGINS_PATH,
  REDIRECTS_PLUGIN_ID,
  PluginConfigError,
  describeSettings,
  getPlugin,
  listPlugins,
  parsePluginsFile,
  parseSettings,
  pluginSkillFiles,
  serializePluginsFile,
  type ClaimSummary,
  type DiscoveryReport,
  type Plugin,
  type PluginsFile,
  type SettingField
} from "@flagstage/plugins";
import {
  ensurePlugins,
  readPluginPublishStatus,
  type PluginPublishStatus
} from "@flagstage/publish";
import { createBlobStore } from "@flagstage/storage";

import { database } from "./guard";
import {
  livePluginsCacheHit,
  readSnapshotPluginsFile,
  type LivePluginsCacheEntry
} from "./plugin-live-cache";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

export type PluginRow = {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  /** Where the plugin's own admin page lives, when it has one apart from the generated form. */
  customHref: string | null;
  fields: SettingField[];
  settings: Record<string, unknown>;
  secrets: Array<{ name: string; description: string; set: boolean }>;
  claims: ClaimSummary[];
  source: "import" | "manual" | null;
  /** Set for a plugin that does something when the site goes live. Null until it has run. */
  publish: { last: PluginPublishStatus | null } | null;
};

function permission(value: string | undefined, fallback: Action): Action {
  return (ACTIONS as readonly string[]).includes(value ?? "") ? (value as Action) : fallback;
}

/**
 * Plugins that the Domains page owns. Their settings are read and changed
 * there, by people who can change the site's domain, and are not listed with
 * the other plugins.
 */
export const DOMAIN_PLUGIN_IDS: readonly string[] = [REDIRECTS_PLUGIN_ID, ORIGIN_ROUTES_PLUGIN_ID];

export function readAction(plugin: Plugin): Action {
  if (DOMAIN_PLUGIN_IDS.includes(plugin.id)) return "site.domains";
  return permission(plugin.hooks.adminPage?.read, "site.read");
}

export function manageAction(plugin: Plugin): Action {
  if (DOMAIN_PLUGIN_IDS.includes(plugin.id)) return "site.domains";
  return permission(plugin.hooks.adminPage?.manage, "site.edit");
}

/** Plugins whose admin pages are routes of their own, ahead of the generated one. */
const CUSTOM_PAGES: Record<string, string> = {
  forms: "plugins/forms",
  webhooks: "plugins/webhooks"
};

async function siteFiles(siteId: string) {
  return readSiteFiles(
    database(),
    createBlobStore(loadConfig()),
    siteId,
    (path) => path === PLUGINS_PATH || path === DISCOVERY_PATH
  );
}

function text(files: Map<string, Uint8Array> | null, path: string): string | null {
  const body = files?.get(path);
  return body ? decoder.decode(body) : null;
}

export async function loadSitePlugins(input: {
  siteId: string;
  base: string;
}): Promise<{ file: PluginsFile; rows: PluginRow[]; discovery: DiscoveryReport | null }> {
  await ensurePlugins();
  const files = await siteFiles(input.siteId);
  const file = parsePluginsFile(text(files, PLUGINS_PATH));
  let discovery: DiscoveryReport | null = null;
  const discoveryText = text(files, DISCOVERY_PATH);
  if (discoveryText) {
    try {
      const parsed = JSON.parse(discoveryText) as DiscoveryReport;
      discovery = parsed.version === 1 ? parsed : null;
    } catch {
      discovery = null;
    }
  }
  const rows: PluginRow[] = [];
  const store = createBlobStore(loadConfig());
  for (const plugin of listPlugins()) {
    const entry = file.plugins[plugin.id];
    const enabled = entry?.enabled ?? plugin.defaultEnabled;
    let settings: Record<string, unknown> = {};
    try {
      settings = parseSettings(plugin, entry?.settings) as Record<string, unknown>;
    } catch {
      settings = (entry?.settings ?? {}) as Record<string, unknown>;
    }
    const set = new Set(await pluginSecretNames(database(), input.siteId, plugin.id));
    rows.push({
      id: plugin.id,
      label: plugin.label,
      description: plugin.description,
      enabled,
      customHref: CUSTOM_PAGES[plugin.id] ? `${input.base}/${CUSTOM_PAGES[plugin.id]}` : null,
      fields: describeSettings(plugin.settings),
      settings,
      secrets: Object.entries(plugin.secrets).map(([name, spec]) => ({
        name,
        description: spec.description,
        set: set.has(name)
      })),
      claims: (discovery?.accepted ?? []).filter((claim) => claim.plugin === plugin.id),
      source: entry?.source ?? null,
      publish: plugin.hooks.publish
        ? { last: await readPluginPublishStatus(store, input.siteId, plugin.id) }
        : null
    });
  }
  return { file, rows, discovery };
}

export type SaveResult = "ok" | "denied" | "missing" | { error: string };

/**
 * Turn a plugin on or off, or change its settings, for one site. The change is
 * a new draft snapshot, like any other edit, so it goes live with Go live.
 * Settings are checked with the plugin's own schema first.
 */
export async function updatePluginConfig(input: {
  principal: Principal;
  siteId: string;
  pluginId: string;
  enabled?: boolean;
  settings?: Record<string, unknown>;
}): Promise<SaveResult> {
  await ensurePlugins();
  const plugin = getPlugin(input.pluginId);
  if (!plugin) return "missing";
  const db = database();
  const rows = await db.select().from(site).where(eq(site.id, input.siteId)).limit(1);
  const found = rows[0];
  if (!found) return "missing";
  if (
    !can(input.principal, manageAction(plugin), { accountId: found.accountId, siteId: found.id })
  ) {
    return "denied";
  }
  const store = createBlobStore(loadConfig());
  const files = await readSiteFiles(
    db,
    store,
    found.id,
    (path) => path === PLUGINS_PATH || path.startsWith(".flagstage/skills/")
  );
  if (!files) return "missing";
  const file = parsePluginsFile(text(files, PLUGINS_PATH));
  const current = file.plugins[plugin.id];
  let settings = current?.settings;
  if (input.settings) {
    try {
      parseSettings(plugin, input.settings);
    } catch (error) {
      return {
        error: error instanceof PluginConfigError ? error.message : "Those settings are not valid."
      };
    }
    settings = input.settings;
  }
  file.plugins[plugin.id] = {
    ...current,
    enabled: input.enabled ?? current?.enabled ?? plugin.defaultEnabled,
    ...(settings ? { settings } : {}),
    source: "manual"
  };
  const configText = serializePluginsFile(file);
  const updates = new Map<string, Uint8Array>([[PLUGINS_PATH, encoder.encode(configText)]]);
  for (const [path, body] of pluginSkillFiles(configText, { siteId: found.id })) {
    if (!files.has(path)) updates.set(path, encoder.encode(body));
  }
  try {
    await commitSiteFiles({ db, store, siteId: found.id, userId: input.principal.id, updates });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The change could not be saved." };
  }
  return "ok";
}

/**
 * The plugin config of the site's live snapshot, read for a request. Plugin
 * routes use it, so a change shows up after Go live. Snapshot contents are immutable,
 * so the parsed file stays cached while the site's live pointer names that snapshot.
 */
const liveCache = new Map<string, LivePluginsCacheEntry>();

export async function readLivePluginsFile(siteId: string): Promise<PluginsFile | null> {
  const db = database();
  const rows = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  const snapshotId = rows[0]?.currentSnapshotId;
  if (!snapshotId) return null;
  const cached = livePluginsCacheHit(liveCache.get(siteId), snapshotId);
  if (cached) return cached;
  const snaps = await db.select().from(snapshot).where(eq(snapshot.id, snapshotId)).limit(1);
  const prefix = snaps[0]?.storagePrefix;
  if (!prefix) return null;
  const file = await readSnapshotPluginsFile(createBlobStore(loadConfig()), prefix);
  liveCache.set(siteId, { snapshotId, file });
  return file;
}

/** The plugin config in the site's draft, which is the live site's until something is saved. */
export async function readDraftPluginsFile(siteId: string): Promise<PluginsFile> {
  const files = await readSiteFiles(
    database(),
    createBlobStore(loadConfig()),
    siteId,
    (path) => path === PLUGINS_PATH
  );
  return parsePluginsFile(text(files, PLUGINS_PATH));
}
