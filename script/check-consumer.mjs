#!/usr/bin/env node
// Installs the packed `@flagstage/*` tarballs into a copy of examples/site-consumer
// with plain npm, then type-checks and runs it. This is the proof that a separate
// repository can depend on Core without pnpm, without this workspace, and without
// the TypeScript sources.
//
//   node script/verify-packages.mjs   # writes .packs/
//   node script/check-consumer.mjs
//
// The copy lives in the OS temp directory so Node cannot resolve a missing
// dependency from this repository's node_modules.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { publishedPackages, root } from "./lib/workspace.mjs";

const packs = join(root, ".packs");
if (!existsSync(packs)) {
  console.error("No .packs directory. Run `node script/verify-packages.mjs` first.");
  process.exit(1);
}

const stage = mkdtempSync(join(tmpdir(), "flagstage-consumer-"));
cpSync(join(root, "examples/site-consumer"), stage, {
  recursive: true,
  filter: (source) => !/node_modules|[\\/]dist$/.test(source)
});

const tarballs = {};
for (const { manifest } of publishedPackages()) {
  const file = join(
    packs,
    `${manifest.name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`
  );
  if (!existsSync(file)) {
    console.error(`Missing ${file}. Run \`node script/verify-packages.mjs\` first.`);
    process.exit(1);
  }
  tarballs[manifest.name] = `file:${file}`;
}

const manifestPath = join(stage, "package.json");
const consumer = JSON.parse(readFileSync(manifestPath, "utf8"));
for (const name of Object.keys(consumer.dependencies)) {
  if (name.startsWith("@flagstage/")) {
    if (!tarballs[name]) throw new Error(`${name} is not a published workspace package`);
    consumer.dependencies[name] = tarballs[name];
  }
}
consumer.overrides = tarballs;
writeFileSync(manifestPath, JSON.stringify(consumer, null, 2) + "\n");

const run = (command, args) => {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd: stage, stdio: "inherit" });
};

// A consumer normally sets skipLibCheck, which also skips our .d.ts files. Check our
// declarations strictly and ignore errors from third-party declarations, which
// are not ours to fix.
function checkOwnDeclarations() {
  console.log("$ tsc --noEmit --skipLibCheck false (errors under node_modules/@flagstage only)");
  let output = "";
  try {
    execFileSync("npx", ["tsc", "--noEmit", "--skipLibCheck", "false"], {
      cwd: stage,
      encoding: "utf8",
      stdio: "pipe",
      maxBuffer: 64 * 1024 * 1024
    });
  } catch (error) {
    output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
  const ours = output.split("\n").filter((line) => /^node_modules\/@flagstage\//.test(line));
  if (ours.length > 0) {
    console.error(ours.join("\n"));
    throw new Error("@flagstage declaration files have type errors");
  }
}

// Imports every public entry point, including subpaths, so a missing dependency or a
// broken export surfaces here even when the example does not use that package.
function importEveryEntry() {
  const specifiers = publishedPackages().flatMap(({ manifest }) =>
    Object.keys(manifest.exports).map((key) => manifest.name + key.slice(1))
  );
  return `for (const name of ${JSON.stringify(specifiers)}) { await import(name); console.log("import ok", name); }`;
}

try {
  run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--no-package-lock"]);
  run("npm", ["run", "build"]);
  checkOwnDeclarations();
  run("node", ["--input-type=module", "-e", importEveryEntry()]);
  run("npm", ["start"]);
  console.log("\nconsumer example installed from tarballs, type-checked, and ran");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
