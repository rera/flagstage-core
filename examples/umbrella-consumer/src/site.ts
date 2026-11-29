import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadFileConfig } from "flagstage/config";
import { loadConfiguredPlugins } from "flagstage/plugins";
import { buildSite, type BuildResult } from "flagstage/sitebuild";

/** The package root, whether this runs from `src/` or from the compiled `dist/src/`. */
export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const configPath = join(root, "flagstage.config.json");
export const sourceDir = join(root, "site");

/**
 * Register the plugins listed in flagstage.config.json. Flagstage does the same
 * thing at boot, so a build here sees exactly what the app sees.
 */
export async function registerConfiguredPlugins(): Promise<string[]> {
  const product = loadFileConfig(configPath);
  return loadConfiguredPlugins({ product, productPath: configPath });
}

/** Build `site/` into `outputDir`, with the plugins the config lists. */
export async function buildLocalSite(
  outputDir: string,
  site: { siteId?: string; appOrigin?: string } = {}
): Promise<BuildResult> {
  await registerConfiguredPlugins();
  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(dirname(outputDir), { recursive: true });
  return buildSite({ sourceDir, outputDir, plugins: { site } });
}
