import { loadConfig } from "@flagstage/config";
import { pluginSecretResolver, pluginSecretsKey } from "@flagstage/core";
import type { Database } from "@flagstage/db";
import {
  PLUGINS_PATH,
  hasPublishHooks,
  listPlugins,
  runPublishHooks,
  type PublishOutcome
} from "@flagstage/plugins";
import {
  outputObjectKey,
  pluginStateKey,
  readOutputManifest,
  readSourceManifest,
  sourceFromManifest,
  type BlobStore
} from "@flagstage/storage";

import { ensurePlugins } from "./plugins";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** The last run of a plugin's publish hook for a site, as its page shows it. */
export type PluginPublishStatus = { at: string; ok: boolean; summary: string };

type StoredState = { version: 1; state: unknown; status: PluginPublishStatus };

async function readStored(
  store: BlobStore,
  siteId: string,
  pluginId: string
): Promise<StoredState | null> {
  const object = await store.get(pluginStateKey(siteId, pluginId));
  if (!object) return null;
  try {
    const parsed = JSON.parse(decoder.decode(object.body)) as Partial<StoredState>;
    if (parsed.version !== 1 || !parsed.status) return null;
    return parsed as StoredState;
  } catch {
    return null;
  }
}

export async function readPluginPublishStatus(
  store: BlobStore,
  siteId: string,
  pluginId: string
): Promise<PluginPublishStatus | null> {
  return (await readStored(store, siteId, pluginId))?.status ?? null;
}

/**
 * Run the publish hooks of the plugins a snapshot turns on, once its files are
 * live. A site with no such plugin costs one read of its plugin config. A hook
 * that fails is recorded on the plugin's page and logged, and does not undo the
 * publish: the next publish runs it again.
 */
export async function runLivePluginPublish(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  storagePrefix: string;
}): Promise<PublishOutcome[]> {
  const { db, store, siteId, storagePrefix } = input;
  await ensurePlugins();
  const source = await readSourceManifest(store, storagePrefix);
  if (!source) return [];
  const config = await sourceFromManifest(store, source).get(PLUGINS_PATH);
  const configText = config ? decoder.decode(config.body) : null;
  if (!hasPublishHooks(configText)) return [];
  const output = await readOutputManifest(store, storagePrefix);
  if (!output) return [];

  const states = new Map<string, unknown>();
  for (const plugin of listPlugins()) {
    if (!plugin.hooks.publish) continue;
    const stored = await readStored(store, siteId, plugin.id);
    if (stored) states.set(plugin.id, stored.state);
  }
  const outcomes = await runPublishHooks({
    configText,
    site: { siteId, appOrigin: process.env.APP_URL },
    readFile: async (path) =>
      (await store.get(outputObjectKey(storagePrefix, output, path)))?.body ?? null,
    secrets: pluginSecretResolver(db, pluginSecretsKey(loadConfig())),
    states,
    log: (line) => console.info(`[plugin-publish] site ${siteId} ${line}`)
  });
  for (const outcome of outcomes) {
    if (outcome.ok && outcome.summary === "") continue;
    const status: PluginPublishStatus = {
      at: new Date().toISOString(),
      ok: outcome.ok,
      summary: outcome.summary
    };
    if (!outcome.ok) {
      console.warn(`[plugin-publish] site ${siteId} ${outcome.plugin} failed: ${outcome.summary}`);
    }
    const stored: StoredState = { version: 1, state: outcome.state ?? null, status };
    await store.put(
      pluginStateKey(siteId, outcome.plugin),
      encoder.encode(JSON.stringify(stored)),
      "application/json"
    );
  }
  return outcomes;
}
