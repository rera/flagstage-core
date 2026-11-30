import { build } from "esbuild";

const shared = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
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
  format: "cjs",
  banner: {},
  entryPoints: ["apps/worker/src/lambda.ts"],
  outfile: "dist/lambda.js"
});

await build({
  ...shared,
  entryPoints: ["apps/cli/src/main.ts"],
  outfile: "dist/cli.mjs"
});
