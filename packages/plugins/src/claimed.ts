import { parsePluginsFile, resolvePlugins } from "./config";
import type { SiteInfo } from "./types";

/**
 * Output path patterns the enabled plugins may write over existing pages.
 * Settings that do not parse give no patterns here. The build reports them.
 */
export function pluginClaimedPaths(
  configText: string | null,
  readFile: (path: string) => string | null,
  site: SiteInfo = {}
): string[] {
  let resolved;
  try {
    resolved = resolvePlugins(parsePluginsFile(configText));
  } catch {
    return [];
  }
  const paths: string[] = [];
  for (const item of resolved) {
    if (!item.enabled) continue;
    try {
      paths.push(
        ...(item.plugin.hooks.claimedPaths?.({ settings: item.settings, site, readFile }) ?? [])
      );
    } catch {
      continue;
    }
  }
  return paths;
}
