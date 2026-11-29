import { copyFileSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { defineConfig } from "tsup";

/**
 * Shared build for every published `@flagstage/*` package. Run it from a
 * package directory with `tsup --config ../../tsup.config.ts`.
 *
 * Entry points come from the package's own `exports` map, which points at
 * `src/*.ts` inside the repository. Each entry becomes `dist/<name>.js` and
 * `dist/<name>.d.ts`, and `publishConfig.exports` repoints the same keys at
 * `dist/` when the package is packed. Dependencies and peer dependencies stay
 * external, so a consumer installs one copy of each.
 */
const cwd = process.cwd();
const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as {
  exports: Record<string, string>;
};

const entry: Record<string, string> = {};
for (const target of Object.values(manifest.exports)) {
  entry[basename(target, ".ts")] = target;
}

export default defineConfig({
  entry,
  format: ["esm"],
  platform: "node",
  target: "node22",
  dts: true,
  clean: true,
  sourcemap: false,
  splitting: true,
  // Optional native dependencies are not in tsup's default external list.
  external: ["sharp"],
  // Apache-2.0 section 4(d): redistributions carry the NOTICE file. pnpm copies
  // LICENSE from the workspace root on pack, but not NOTICE.
  onSuccess: async () => {
    copyFileSync(join(cwd, "../../NOTICE"), join(cwd, "NOTICE"));
  }
});
