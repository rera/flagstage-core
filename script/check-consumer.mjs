#!/usr/bin/env node
// Installs the packed tarballs into copies of the example site repositories with plain
// npm, then type-checks and runs each one. This is the proof that a separate repository
// can depend on Core without pnpm, without this workspace, and without the TypeScript
// sources.
//
//   node script/verify-packages.mjs   # writes .packs/
//   node script/check-consumer.mjs
//
// Consumer paths:
//   examples/site-consumer      depends on the separate @flagstage/* packages
//   examples/umbrella-consumer  depends only on the `flagstage` umbrella package
//   examples/site-repo          the umbrella package plus a site-private plugin loaded
//                               from flagstage.config.json, with its own tests
//
// Each copy lives in the OS temp directory so Node cannot resolve a missing
// dependency from this repository's node_modules.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { UMBRELLA, publishedPackages, root, tarballName } from "./lib/workspace.mjs";

const examples = ["site-consumer", "umbrella-consumer", "site-repo"];

const packs = join(root, ".packs");
if (!existsSync(packs)) {
  console.error("No .packs directory. Run `node script/verify-packages.mjs` first.");
  process.exit(1);
}

const published = publishedPackages();
const tarballs = {};
for (const { manifest } of published) {
  const file = join(packs, tarballName(manifest));
  if (!existsSync(file)) {
    console.error(`Missing ${file}. Run \`node script/verify-packages.mjs\` first.`);
    process.exit(1);
  }
  tarballs[manifest.name] = `file:${file}`;
}

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

/** `@flagstage/core` + `./skill-document` becomes `@flagstage/core/skill-document`. */
function entryPoints(names) {
  return published
    .filter(({ manifest }) => names.includes(manifest.name))
    .flatMap(({ manifest }) =>
      Object.keys(manifest.exports).map((key) => manifest.name + key.slice(1))
    );
}

function checkExample(example) {
  console.log(`\n=== examples/${example}`);
  const stage = mkdtempSync(join(tmpdir(), `flagstage-${example}-`));
  cpSync(join(root, "examples", example), stage, {
    recursive: true,
    filter: (source) => !/node_modules|[\\/]dist$/.test(source)
  });

  const manifestPath = join(stage, "package.json");
  const consumer = JSON.parse(readFileSync(manifestPath, "utf8"));
  const direct = Object.keys(consumer.dependencies);
  const umbrellaOnly = direct.includes(UMBRELLA);

  if (umbrellaOnly) {
    const scoped = direct.filter((name) => name.startsWith("@flagstage/"));
    if (scoped.length > 0) throw new Error(`${example} must not depend on ${scoped.join(", ")}`);
    const leaks = sourceFiles(join(stage, "src")).filter((file) =>
      readFileSync(file, "utf8").includes("@flagstage/")
    );
    if (leaks.length > 0) throw new Error(`${example} names @flagstage/* in ${leaks.join(", ")}`);
  }

  for (const name of direct) {
    if (name === UMBRELLA || name.startsWith("@flagstage/")) {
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
  // declarations strictly and ignore errors from third-party declarations, which are
  // not ours to fix.
  function checkOwnDeclarations() {
    console.log("$ tsc --noEmit --skipLibCheck false (errors in our packages only)");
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
    const ours = output
      .split("\n")
      .filter((line) => /^node_modules\/(@flagstage|flagstage)\//.test(line));
    if (ours.length > 0) {
      console.error(ours.join("\n"));
      throw new Error("Flagstage declaration files have type errors");
    }
  }

  // Imports every public entry point, including subpaths, so a missing dependency or a
  // broken export surfaces here even when the example does not use that entry.
  const names = umbrellaOnly
    ? [UMBRELLA]
    : published.map(({ manifest }) => manifest.name).filter((name) => name !== UMBRELLA);
  const specifiers = entryPoints(names);
  const importAll = `for (const name of ${JSON.stringify(specifiers)}) { await import(name); console.log("import ok", name); }`;

  try {
    run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--no-package-lock"]);
    run("npm", ["run", "build"]);
    checkOwnDeclarations();
    run("node", ["--input-type=module", "-e", importAll]);
    run("npm", ["start"]);
    if (consumer.scripts?.test) run("npm", ["test"]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

for (const example of examples) checkExample(example);
console.log("\nevery consumer example installed from tarballs, type-checked, and ran");
