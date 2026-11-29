import type { z } from "zod";

import { PLUGIN_API_VERSION } from "./sdk";
import type { Plugin, PluginDefinition, PluginHooks } from "./types";

/**
 * One registry per process, even when a bundler loads this module twice (the
 * web app has separate bundles for pages, routes, and actions).
 */
type State = { plugins: Map<string, Plugin>; revision: number };
const KEY = Symbol.for("flagstage.plugin-registry");
const holder = globalThis as unknown as Record<symbol, State | undefined>;
const state: State = (holder[KEY] ??= { plugins: new Map(), revision: 0 });
const plugins = state.plugins;

const SECRET_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const ID = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * Register a plugin. Call it in every process that builds, imports, or serves
 * the admin pages. Registering an id that is already present replaces it.
 */
export function registerPlugin<T extends z.ZodTypeAny>(definition: PluginDefinition<T>): Plugin {
  const id = definition.id.trim();
  if (!ID.test(id)) {
    throw new Error(
      `A plugin id is lowercase letters, digits, and dashes, and starts with a letter ("${definition.id}").`
    );
  }
  if (!definition.label.trim()) throw new Error("A plugin needs a label.");
  const apiVersion = definition.apiVersion ?? PLUGIN_API_VERSION;
  if (!Number.isInteger(apiVersion) || apiVersion < 1 || apiVersion > PLUGIN_API_VERSION) {
    throw new Error(
      `Plugin "${id}" was written for plugin API ${apiVersion}. This host provides API ${PLUGIN_API_VERSION}. Upgrade core, or use a version of the plugin built for API ${PLUGIN_API_VERSION}.`
    );
  }
  for (const name of Object.keys(definition.secrets ?? {})) {
    if (!SECRET_NAME.test(name)) {
      throw new Error(
        `Plugin "${id}" secret "${name}" must be lowercase letters, digits, and underscores.`
      );
    }
  }
  const defaults = definition.settings.safeParse({});
  if (!defaults.success) {
    throw new Error(
      `Plugin "${id}" settings need a default for every field, so an empty object must parse.`
    );
  }
  const plugin: Plugin = {
    id,
    label: definition.label.trim(),
    description: definition.description?.trim() ?? "",
    version: definition.version ?? "1",
    settings: definition.settings,
    apiVersion,
    secrets: definition.secrets ?? {},
    defaultEnabled: definition.defaultEnabled ?? false,
    priority: definition.priority ?? 0,
    hooks: (definition.hooks ?? {}) as PluginHooks<unknown>
  };
  plugins.set(id, plugin);
  state.revision += 1;
  return plugin;
}

export function getPlugin(id: string): Plugin | undefined {
  return plugins.get(id);
}

/** Registered plugins, sorted by label then id. */
export function listPlugins(): Plugin[] {
  return [...plugins.values()].sort(
    (left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id)
  );
}

export function unregisterPlugin(id: string): boolean {
  const removed = plugins.delete(id);
  if (removed) state.revision += 1;
  return removed;
}

/** Changes whenever the registry does. Caches key on it. */
export function registryRevision(): number {
  return state.revision;
}
