#!/usr/bin/env node
// Fails when a tracked file, or its name, mentions a customer or an organization that
// must not appear in this repository. Fixtures, docs, and seed data use made-up names.
//
//   node script/check-names.mjs

import { ALLOWLIST, findNames } from "./lib/names.mjs";
import { root } from "./lib/workspace.mjs";

const found = findNames(root);
if (found.length > 0) {
  for (const { file, line, text } of found) {
    console.error(`${file}:${line}: ${text.slice(0, 160)}`);
  }
  console.error(
    `\n${found.length} forbidden name${found.length === 1 ? "" : "s"} in tracked files. ` +
      "Use a made-up name such as Acme or example.com."
  );
  process.exit(1);
}
console.log(`no forbidden names in tracked files (${ALLOWLIST.length} allowlisted file)`);
