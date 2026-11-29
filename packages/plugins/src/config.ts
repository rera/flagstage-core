import { listPlugins } from "./registry";
import type { Plugin } from "./types";

export const PLUGINS_PATH = ".flagstage/plugins.json";
export const DISCOVERY_PATH = ".flagstage/discovery.json";

/** Who last set a plugin's entry. A re-import leaves `manual` entries alone. */
export type EntrySource = "import" | "manual";

export type PluginEntry = {
  enabled?: boolean;
  settings?: Record<string, unknown>;
  source?: EntrySource;
};

export type PluginsFile = {
  version: 1;
  plugins: Record<string, PluginEntry>;
};

export class PluginConfigError extends Error {
  readonly pluginId: string | undefined;

  constructor(message: string, pluginId?: string) {
    super(message);
    this.name = "PluginConfigError";
    this.pluginId = pluginId;
  }
}

export function emptyPluginsFile(): PluginsFile {
  return { version: 1, plugins: {} };
}

/** Read `.flagstage/plugins.json`. A missing or empty file is an empty config. */
export function parsePluginsFile(text: string | null | undefined): PluginsFile {
  if (text === null || text === undefined || text.trim() === "") return emptyPluginsFile();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PluginConfigError(`${PLUGINS_PATH} is not valid JSON.`);
  }
  if (!isRecord(parsed)) throw new PluginConfigError(`${PLUGINS_PATH} must be a JSON object.`);
  if (parsed.version !== 1) throw new PluginConfigError(`${PLUGINS_PATH} must have "version": 1.`);
  const raw = parsed.plugins;
  if (raw === undefined) return emptyPluginsFile();
  if (!isRecord(raw)) throw new PluginConfigError(`${PLUGINS_PATH} "plugins" must be an object.`);
  const plugins: Record<string, PluginEntry> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!isRecord(value)) throw new PluginConfigError(`Plugin "${id}" must be an object.`, id);
    const entry: PluginEntry = {};
    if (value.enabled !== undefined) {
      if (typeof value.enabled !== "boolean") {
        throw new PluginConfigError(`Plugin "${id}" enabled must be true or false.`, id);
      }
      entry.enabled = value.enabled;
    }
    if (value.settings !== undefined) {
      if (!isRecord(value.settings)) {
        throw new PluginConfigError(`Plugin "${id}" settings must be an object.`, id);
      }
      entry.settings = value.settings;
    }
    if (value.source === "import" || value.source === "manual") entry.source = value.source;
    plugins[id] = entry;
  }
  return { version: 1, plugins };
}

export function serializePluginsFile(file: PluginsFile): string {
  const ordered: Record<string, PluginEntry> = {};
  for (const id of Object.keys(file.plugins).sort()) {
    const entry = file.plugins[id];
    if (entry) ordered[id] = entry;
  }
  return `${JSON.stringify({ version: 1, plugins: ordered }, null, 2)}\n`;
}

export type ResolvedPlugin = {
  plugin: Plugin;
  enabled: boolean;
  /** Settings after the plugin's schema filled in defaults. */
  settings: unknown;
  entry: PluginEntry | undefined;
};

/** Parse one plugin's settings with its schema. */
export function parseSettings(plugin: Plugin, raw: unknown): unknown {
  const result = plugin.settings.safeParse(raw ?? {});
  if (result.success) return result.data;
  const detail = result.error.issues
    .map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`)
    .join("; ");
  throw new PluginConfigError(`Plugin "${plugin.id}" settings are not valid. ${detail}`, plugin.id);
}

/**
 * Every registered plugin with its state for this site. A plugin with no
 * entry takes its `defaultEnabled`. An entry for a plugin that is not
 * registered in this process is ignored, and stays in the file.
 * A disabled plugin's settings are not checked.
 */
export function resolvePlugins(file: PluginsFile): ResolvedPlugin[] {
  return listPlugins().map((plugin) => {
    const entry = file.plugins[plugin.id];
    const enabled = entry?.enabled ?? plugin.defaultEnabled;
    return {
      plugin,
      enabled,
      settings: enabled ? parseSettings(plugin, entry?.settings) : undefined,
      entry
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
