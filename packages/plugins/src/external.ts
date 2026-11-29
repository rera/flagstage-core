import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { PLUGIN_API_VERSION, definePlugin } from "./sdk";
import { getPlugin, registerPlugin, unregisterPlugin } from "./registry";
import type { PluginDefinition } from "./types";

export type PluginSource = {
  /** `plugins` from `flagstage.config.json`. */
  product?: { plugins?: string[] };
  /** Path of that file. Relative module paths resolve from its directory. */
  productPath?: string;
};

type Loaded = { specifier: string; ids: string[] };

const loaded = new Map<string, Promise<Loaded>>();

function isDefinition(value: unknown): value is PluginDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    typeof (value as { label?: unknown }).label === "string" &&
    typeof (value as { settings?: unknown }).settings === "object"
  );
}

function resolveSpecifier(specifier: string, baseDir: string): string {
  if (specifier.startsWith(".") || isAbsolute(specifier)) {
    const full = resolve(baseDir, specifier);
    if (!existsSync(full)) throw new Error(`Plugin module ${specifier} was not found at ${full}.`);
    return pathToFileURL(full).href;
  }
  const require = createRequire(resolve(baseDir, "package.json"));
  try {
    return pathToFileURL(require.resolve(specifier)).href;
  } catch {
    throw new Error(
      `Plugin package ${specifier} could not be resolved from ${baseDir}. Is it installed in the site repo?`
    );
  }
}

async function loadOne(specifier: string, baseDir: string): Promise<Loaded> {
  const url = resolveSpecifier(specifier, baseDir);
  const module = (await import(/* webpackIgnore: true */ url)) as {
    default?: unknown;
    plugins?: unknown;
  };
  let exported: unknown = module.plugins ?? module.default;
  if (typeof exported === "function") {
    exported = await (exported as (host: unknown) => unknown)({
      apiVersion: PLUGIN_API_VERSION,
      z,
      definePlugin
    });
  }
  const list = Array.isArray(exported) ? exported : [exported];
  if (!list.every(isDefinition)) {
    throw new Error(
      `Plugin module ${specifier} must export a plugin made with definePlugin, a list of them, or a function that returns either.`
    );
  }
  const ids: string[] = [];
  const previous = new Map(list.map((entry) => [entry.id.trim(), getPlugin(entry.id.trim())]));
  try {
    for (const entry of list) {
      ids.push(registerPlugin(entry).id);
    }
  } catch (error) {
    for (const [id, plugin] of previous) {
      if (plugin) registerPlugin(plugin);
      else unregisterPlugin(id);
    }
    throw error;
  }
  return { specifier, ids };
}

/**
 * Import and register the plugin modules a consuming site lists in
 * `flagstage.config.json`, under `plugins`. Each entry is a package name or a
 * path relative to that file. A module is loaded once per process. Call it
 * before anything reads the registry: boot, an import, a build, or an admin
 * page. A module that fails to load throws, and names the module.
 */
export async function loadConfiguredPlugins(source: PluginSource): Promise<string[]> {
  const specifiers = source.product?.plugins ?? [];
  if (specifiers.length === 0) return [];
  const baseDir = source.productPath ? dirname(resolve(source.productPath)) : process.cwd();
  const ids: string[] = [];
  for (const specifier of specifiers) {
    const key = `${baseDir}\0${specifier}`;
    let pending = loaded.get(key);
    if (!pending) {
      pending = loadOne(specifier, baseDir);
      loaded.set(key, pending);
      pending.catch(() => loaded.delete(key));
    }
    ids.push(...(await pending).ids);
  }
  return ids;
}

/** Forget what was loaded. For tests. */
export function resetLoadedPlugins(): void {
  loaded.clear();
}
