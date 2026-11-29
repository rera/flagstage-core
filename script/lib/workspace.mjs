import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Every workspace package under `apps/` and `packages/`, with its parsed manifest. */
export function workspacePackages() {
  const found = [];
  for (const group of ["apps", "packages"]) {
    const base = join(root, group);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const manifestPath = join(base, entry.name, "package.json");
      if (!entry.isDirectory() || !existsSync(manifestPath)) continue;
      found.push({
        dir: join(base, entry.name),
        manifest: JSON.parse(readFileSync(manifestPath, "utf8"))
      });
    }
  }
  return found.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
}

/** Packages without `private: true`. These are the ones the publish workflow ships. */
export function publishedPackages() {
  return workspacePackages().filter((pkg) => pkg.manifest.private !== true);
}

/** The unscoped package that depends on and re-exports every `@flagstage/*` package. */
export const UMBRELLA = "flagstage";

/** The file `pnpm pack` writes for a package, for example `flagstage-core-0.1.0.tgz`. */
export function tarballName(manifest) {
  return `${manifest.name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`;
}
