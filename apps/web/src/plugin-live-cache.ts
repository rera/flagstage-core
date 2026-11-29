import type { PluginsFile } from "@flagstage/plugins";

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
