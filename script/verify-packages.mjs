#!/usr/bin/env node
// Proves every published workspace package can be packed and installed on its own.
//
//   node script/verify-packages.mjs [--out <dir>]
//
// 1. Checks the manifests: scope, license, `files`, and that `publishConfig.exports`
//    mirrors `exports` with `dist/` targets.
// 2. Checks that no published package depends on a private workspace package.
// 3. Runs `pnpm pack` (which builds through `prepack`) and inspects each tarball:
//    every export target exists, nothing points at `src/`, no `workspace:` specs remain.
//
// Tarballs land in `--out` (default `.packs/`) for `script/check-consumer.mjs`.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { publishedPackages, root, workspacePackages } from "./lib/workspace.mjs";

const outFlag = process.argv.indexOf("--out");
const outDir = resolve(root, outFlag > -1 ? process.argv[outFlag + 1] : ".packs");

const failures = [];
const fail = (name, message) => failures.push(`${name}: ${message}`);

const all = workspacePackages();
const privateNames = new Set(
  all.filter((pkg) => pkg.manifest.private === true).map((p) => p.manifest.name)
);
const published = publishedPackages();

if (published.length === 0) {
  console.error("No published packages found.");
  process.exit(1);
}

const versions = new Set(published.map((pkg) => pkg.manifest.version));
if (versions.size > 1) {
  fail("workspace", `published packages must share one version, found ${[...versions].join(", ")}`);
}

for (const { manifest } of published) {
  const name = manifest.name;
  if (!name.startsWith("@flagstage/")) fail(name, "published packages use the @flagstage/ scope");
  if (manifest.license !== "Apache-2.0") fail(name, "license must be Apache-2.0");
  if (manifest.type !== "module") fail(name, 'type must be "module"');
  if (!manifest.files?.includes("dist")) fail(name, 'files must include "dist"');
  if (manifest.publishConfig?.access !== "public")
    fail(name, 'publishConfig.access must be "public"');

  const sourceKeys = Object.keys(manifest.exports ?? {}).sort();
  const distExports = manifest.publishConfig?.exports ?? {};
  if (JSON.stringify(sourceKeys) !== JSON.stringify(Object.keys(distExports).sort())) {
    fail(name, "publishConfig.exports must list the same subpaths as exports");
  }
  for (const [key, target] of Object.entries(distExports)) {
    if (!target.types?.startsWith("./dist/") || !target.default?.startsWith("./dist/")) {
      fail(name, `publishConfig.exports["${key}"] must point types and default at ./dist/`);
    }
  }

  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const dep of Object.keys(manifest[field] ?? {})) {
      if (privateNames.has(dep)) fail(name, `${field} includes private workspace package ${dep}`);
    }
  }
}

if (failures.length > 0) {
  console.error(failures.map((line) => `  - ${line}`).join("\n"));
  process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const tar = (...args) =>
  execFileSync("tar", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

for (const { dir, manifest } of published) {
  const name = manifest.name;
  execFileSync("pnpm", ["pack", "--pack-destination", outDir], { cwd: dir, stdio: "pipe" });
  const tarball = join(
    outDir,
    `${name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`
  );

  const files = new Set(
    tar("-tzf", tarball)
      .split("\n")
      .filter(Boolean)
      .map((entry) => entry.replace(/^package\//, ""))
  );
  const packed = JSON.parse(tar("-xzOf", tarball, "package/package.json"));

  const targets = new Set();
  for (const entry of Object.values(packed.exports ?? {})) {
    targets.add(entry.types);
    targets.add(entry.default);
  }
  targets.add(packed.main);
  targets.add(packed.types);
  for (const target of targets) {
    if (!target) fail(name, "packed manifest is missing main, types, or an export target");
    else if (!files.has(target.replace(/^\.\//, ""))) fail(name, `tarball has no ${target}`);
  }

  if (JSON.stringify(packed).includes("/src/")) fail(name, "packed manifest still points at src/");
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [dep, range] of Object.entries(packed[field] ?? {})) {
      if (String(range).startsWith("workspace:")) fail(name, `${dep} is still ${range}`);
    }
  }
  for (const path of files) {
    if (path.startsWith("src/") || path.endsWith(".test.ts") || path === ".env") {
      fail(name, `tarball includes ${path}`);
    }
  }
  for (const required of ["LICENSE", "NOTICE"]) {
    if (!files.has(required)) fail(name, `tarball has no ${required}`);
  }

  console.log(`ok  ${name}@${manifest.version}  ${files.size} files`);
}

if (failures.length > 0) {
  console.error(failures.map((line) => `  - ${line}`).join("\n"));
  process.exit(1);
}
console.log(`\n${published.length} packages packed into ${outDir}`);
