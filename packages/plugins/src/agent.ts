import {
  PLUGINS_PATH,
  parsePluginsFile,
  parseSettings,
  resolvePlugins,
  serializePluginsFile,
  type ResolvedPlugin
} from "./config";
import type { AgentTool, SiteInfo } from "./types";

export type WorkspaceIO = {
  read(path: string): string | null;
  write(path: string, text: string): void;
  list(glob?: string): string[];
};

export type PluginToolSpec = { name: string; description: string; input: object };

function toolName(pluginId: string, name: string): string {
  return `${pluginId.replaceAll("-", "_")}_${name}`;
}

type Bound = { item: ResolvedPlugin; tool: AgentTool; name: string };

function bound(configText: string | null, site: SiteInfo): Bound[] {
  const out: Bound[] = [];
  for (const item of resolvePlugins(parsePluginsFile(configText))) {
    if (!item.enabled) continue;
    const tools = item.plugin.hooks.agentTools?.({ settings: item.settings, site }) ?? [];
    for (const tool of tools) out.push({ item, tool, name: toolName(item.plugin.id, tool.name) });
  }
  return out;
}

/** Tools the editor gets from the plugins that are on for this site. */
export function pluginToolSpecs(configText: string | null, site: SiteInfo = {}): PluginToolSpec[] {
  return bound(configText, site).map(({ tool, name, item }) => ({
    name,
    description: `${item.plugin.label}: ${tool.description}`,
    input: tool.input
  }));
}

export type PluginToolOutcome = {
  body: unknown;
  files: string[];
  error?: string;
};

/**
 * Run one plugin tool against an edit workspace. Returns null when no enabled
 * plugin owns the name. A tool can change its plugin's settings with
 * `setSettings`, which checks them with the plugin's schema first. It cannot
 * write other files under `.flagstage/`.
 */
export function runPluginTool(
  name: string,
  input: unknown,
  io: WorkspaceIO,
  site: SiteInfo = {}
): PluginToolOutcome | null {
  const found = bound(io.read(PLUGINS_PATH), site).find((entry) => entry.name === name);
  if (!found) return null;
  const written = new Set<string>();
  const guarded = (path: string): boolean => !path.split("/").includes(".flagstage");
  try {
    const result = found.tool.run({
      input,
      settings: found.item.settings,
      read: (path) => io.read(path),
      write: (path, text) => {
        if (!guarded(path)) throw new Error(`A plugin tool cannot write ${path}.`);
        io.write(path, text);
        written.add(path);
      },
      list: (glob) => io.list(glob),
      setSettings: (next) => {
        const checked = parseSettings(found.item.plugin, next);
        const file = parsePluginsFile(io.read(PLUGINS_PATH));
        file.plugins[found.item.plugin.id] = {
          ...file.plugins[found.item.plugin.id],
          enabled: true,
          settings: checked as Record<string, unknown>,
          source: "manual"
        };
        io.write(PLUGINS_PATH, serializePluginsFile(file));
        written.add(PLUGINS_PATH);
      }
    });
    const files = [...new Set([...(result.files ?? []), ...written])];
    return result.error
      ? { body: { error: result.error }, files, error: result.error }
      : { body: result.body, files };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The plugin tool failed.";
    return { body: { error: message }, files: [...written], error: message };
  }
}
