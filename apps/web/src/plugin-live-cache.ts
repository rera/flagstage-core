import { PLUGINS_PATH, parsePluginsFile, type PluginsFile } from "@flagstage/plugins";
import { openSource, type BlobStore } from "@flagstage/storage";

export type LivePluginsCacheEntry = {
  snapshotId: string;
  file: PluginsFile;
};

export function livePluginsCacheHit(
  entry: LivePluginsCacheEntry | undefined,
  snapshotId: string
): PluginsFile | null {
  return entry?.snapshotId === snapshotId ? entry.file : null;
}

/**
 * A snapshot's plugin config, read through its source manifest. Snapshot source
 * is not stored under `src/` keys, so a raw key read would find nothing and
 * every plugin would look unconfigured.
 */
export async function readSnapshotPluginsFile(
  store: BlobStore,
  storagePrefix: string
): Promise<PluginsFile> {
  const object = await (await openSource(store, storagePrefix)).get(PLUGINS_PATH);
  return parsePluginsFile(object ? new TextDecoder().decode(object.body) : null);
}
