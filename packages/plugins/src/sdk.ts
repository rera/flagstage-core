import type { z } from "zod";

import type { PluginDefinition } from "./types";

/**
 * The plugin API version. It is bumped, and the old value is dropped, only in
 * a breaking change to the hook contract. A plugin states the version it was
 * written for in `apiVersion`. Additive changes (a new optional hook) do not
 * bump it.
 */
export const PLUGIN_API_VERSION = 1;

/**
 * Describe a plugin with full type checking. It returns its argument, so a
 * plugin package can export it without importing the registry:
 *
 * ```ts
 * export default definePlugin({ id: "leaderboards", label: "Leaderboards", settings, hooks });
 * ```
 *
 * The host registers what a plugin module exports. See {@link PluginModule}.
 */
export function definePlugin<T extends z.ZodTypeAny>(
  definition: PluginDefinition<T>
): PluginDefinition<T> {
  return definition;
}

/**
 * What a plugin module may export as `default`: one definition, a list of
 * them, or a function that returns either. A function lets a consuming site
 * read its own environment before it describes the plugin.
 */
export type PluginModule =
  | PluginDefinition
  | PluginDefinition[]
  | (() => PluginDefinition | PluginDefinition[] | Promise<PluginDefinition | PluginDefinition[]>);
