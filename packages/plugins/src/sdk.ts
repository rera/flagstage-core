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

/** What the host passes to a plugin module that exports a function. */
export type PluginHost = {
  /** The plugin API version this host provides. */
  apiVersion: number;
  /** The host's zod, so the plugin's settings schema is the host's own. */
  z: typeof import("zod").z;
  definePlugin: typeof definePlugin;
};

/**
 * What a plugin module may export as `default`: one definition, a list of
 * them, or a function that takes the {@link PluginHost} and returns either.
 *
 * The function form needs no runtime import from core: the host loads plugin
 * modules with plain Node, so a module that imports `@flagstage/plugins` (which
 * is TypeScript) would not load. Import types only, and take `z` and
 * `definePlugin` from the host.
 */
export type PluginModule =
  | PluginDefinition
  | PluginDefinition[]
  | ((
      host: PluginHost
    ) => PluginDefinition | PluginDefinition[] | Promise<PluginDefinition | PluginDefinition[]>);
