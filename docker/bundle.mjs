import { build } from "esbuild";

const shared = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: {
    js: "import { createRequire as __bundleCreateRequire } from 'node:module'; const require = __bundleCreateRequire(import.meta.url);"
  },
  // Sharp is a native module. The image installs it beside the bundles. Playwright
  // finds its browser through its own package files, so it stays a real package too.
  external: ["sharp", "playwright-core"],
  logLevel: "info"
};

await build({
  ...shared,
  entryPoints: ["apps/worker/src/main.ts"],
  outfile: "dist/import.mjs"
});

await build({
  ...shared,
  entryPoints: ["apps/worker/src/microvm.ts"],
  outfile: "dist/microvm.mjs"
});

await build({
  ...shared,
  format: "cjs",
  // The Lambda runtime interface client loads a CommonJS handler. esbuild leaves
  // import.meta.url undefined in CommonJS output, and modules read it at load time
  // to find files that sit beside the bundle.
  banner: { js: "const import_meta_url = require('node:url').pathToFileURL(__filename).href;" },
  define: { "import.meta.url": "import_meta_url" },
  entryPoints: ["docker/lambda.mjs"],
  outfile: "dist/lambda.js"
});

await build({
  ...shared,
  entryPoints: ["apps/cli/src/main.ts"],
  outfile: "dist/cli.mjs"
});

await build({
  ...shared,
  entryPoints: ["apps/web/src/publish-worker.ts"],
  outfile: "dist/publish.mjs"
});
