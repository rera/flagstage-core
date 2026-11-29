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
  const pending = new Map<string, string>();
  const normalize = (path: string): string => path.replaceAll("\\", "/");
  const guarded = (path: string): boolean => !normalize(path).split("/").includes(".flagstage");
  const read = (path: string): string | null => {
    const normalized = normalize(path);
    return pending.get(normalized) ?? io.read(normalized);
  };
  const write = (path: string, text: string): void => {
    const normalized = normalize(path);
    if (!guarded(normalized)) throw new Error(`A plugin tool cannot write ${normalized}.`);
    pending.set(normalized, text);
    written.add(normalized);
  };
  try {
    const result = found.tool.run({
      input,
      settings: found.item.settings,
      read,
      write,
      list: (glob) => [
        ...new Set([...io.list(glob), ...[...pending.keys()].filter((path) => guarded(path))])
      ],
      setSettings: (next) => {
        const checked = parseSettings(found.item.plugin, next);
        const file = parsePluginsFile(read(PLUGINS_PATH));
        file.plugins[found.item.plugin.id] = {
          ...file.plugins[found.item.plugin.id],
          enabled: true,
          settings: checked as Record<string, unknown>,
          source: "manual"
        };
        pending.set(PLUGINS_PATH, serializePluginsFile(file));
        written.add(PLUGINS_PATH);
      }
    });
    if (result.error) {
      return { body: { error: result.error }, files: [], error: result.error };
    }
    for (const [path, text] of pending) io.write(path, text);
    const files = [...new Set([...(result.files ?? []), ...written])];
    return { body: result.body, files };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The plugin tool failed.";
    return { body: { error: message }, files: [], error: message };
  }
}
