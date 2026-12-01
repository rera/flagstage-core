import type { Config } from "@flagstage/config";

import type { CapOverrides } from "./caps";
import type { RenderMode, RenderOptions } from "./render";

type ImportEnvironment = Pick<
  Config,
  | "IMPORT_MAX_PAGES"
  | "IMPORT_MAX_ASSETS"
  | "IMPORT_HOST_INTERVAL_MS"
  | "IMPORT_RENDER"
  | "IMPORT_RENDER_CONCURRENCY"
  | "IMPORT_RENDER_TIMEOUT_MS"
  | "IMPORT_RENDER_NO_SANDBOX"
>;

/**
 * The cap overrides the environment asks for. A run that has its own, such as
 * the CLI flags, passes them to `mergeCapOverrides` ahead of these.
 */
export function capOverridesFromConfig(config: ImportEnvironment): CapOverrides {
  return {
    ...(config.IMPORT_MAX_PAGES === undefined ? {} : { maxPages: config.IMPORT_MAX_PAGES }),
    ...(config.IMPORT_MAX_ASSETS === undefined ? {} : { maxAssets: config.IMPORT_MAX_ASSETS })
  };
}

/** The render settings from the environment. `mode` replaces `IMPORT_RENDER`, for a flag. */
export function renderOptionsFromConfig(
  config: ImportEnvironment,
  mode?: RenderMode
): RenderOptions {
  return {
    mode: mode ?? config.IMPORT_RENDER,
    concurrency: config.IMPORT_RENDER_CONCURRENCY,
    idleTimeoutMs: config.IMPORT_RENDER_TIMEOUT_MS,
    noSandbox: config.IMPORT_RENDER_NO_SANDBOX
  };
}

/** Milliseconds between two requests to the imported site, from `IMPORT_HOST_INTERVAL_MS`. */
export function hostIntervalFromConfig(config: ImportEnvironment): number {
  return config.IMPORT_HOST_INTERVAL_MS;
}
