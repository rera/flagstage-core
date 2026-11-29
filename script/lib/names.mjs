import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The names are written in pieces so this file does not match its own check. The first
// piece also covers longer names that start with it.
export const FORBIDDEN = new RegExp(
  ["p" + "ga", "56u5qdsj" + "ym8c", "profession" + "al[\\s-]+golf" + "ers"].join("|"),
  "i"
);

// Text to ignore in a file before it is checked. Keep this list short: every entry is a
// place where the check cannot see a real name.
export const ALLOWLIST = [
  {
    path: "pnpm-lock.yaml",
    // A base64 integrity hash can contain any three letters by chance.
    ignore: /sha\d{3}-[A-Za-z0-9+/=]+/g,
    reason: "lockfile integrity hashes"
  }
];

export function trackedFiles(root) {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  return out.split("\0").filter(Boolean);
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

/** Every line of a tracked text file, and every tracked path, that names a forbidden word. */
export function findNames(root, files = trackedFiles(root)) {
  const found = [];
  for (const file of files) {
    if (FORBIDDEN.test(file)) found.push({ file, line: 0, text: "(file name)" });
    const absolute = join(root, file);
    if (!existsSync(absolute)) continue;
    const buffer = readFileSync(absolute);
    if (isBinary(buffer)) continue;
    const ignores = ALLOWLIST.filter((entry) => entry.path === file).map((entry) => entry.ignore);
    buffer
      .toString("utf8")
      .split("\n")
      .forEach((text, index) => {
        const visible = ignores.reduce((line, ignore) => line.replace(ignore, ""), text);
        if (FORBIDDEN.test(visible)) found.push({ file, line: index + 1, text: text.trim() });
      });
  }
  return found;
}
