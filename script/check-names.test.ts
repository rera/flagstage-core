import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findNames } from "./lib/names.mjs";
import { root } from "./lib/workspace.mjs";

const word = ["p", "ga"].join("");
const space = ["56u5qdsj", "ym8c"].join("");

describe("findNames", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "flagstage-names-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function track(path: string, text: string | Buffer) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
    execFileSync("git", ["add", path], { cwd: dir });
  }

  it("reports a name in any case, a space id, and a name in a path", () => {
    track("docs/a.md", `fine\nThe ${word.toUpperCase()}hq team\n`);
    track("src/b.ts", `const id = "${space}";\n`);
    track(`${word}-notes.txt`, "nothing here\n");

    expect(findNames(dir)).toEqual([
      { file: "docs/a.md", line: 2, text: `The ${word.toUpperCase()}hq team` },
      { file: `${word}-notes.txt`, line: 0, text: "(file name)" },
      { file: "src/b.ts", line: 1, text: `const id = "${space}";` }
    ]);
  });

  it("reports the organization's spelled-out name", () => {
    const full = ["Professional", "Golfers"].join(" ");
    track("docs/c.md", `Run by the ${full}' Association.\nRun by the ${full.replace(" ", "-")}.\n`);
    expect(findNames(dir)).toEqual([
      { file: "docs/c.md", line: 1, text: `Run by the ${full}' Association.` },
      { file: "docs/c.md", line: 2, text: `Run by the ${full.replace(" ", "-")}.` }
    ]);
  });

  it("passes neutral text, and skips binary files", () => {
    track("README.md", "Acme publishes at example.com.\n");
    track("image.png", Buffer.from([0, 1, 2, ...Buffer.from(word), 3]));
    expect(findNames(dir)).toEqual([]);
  });

  it("ignores lockfile integrity hashes but not other text in the lockfile", () => {
    track(
      "pnpm-lock.yaml",
      `resolution: {integrity: sha512-Xfn37OLZx03+PCU7qWx9DTv2FCRh1E6fk2+wONeNY15HX${word}tkNmPQegRxW5JyRel9T7wrog==}\n`
    );
    expect(findNames(dir)).toEqual([]);
    track("pnpm-lock.yaml", `# built for ${word}\n`);
    expect(findNames(dir)).toEqual([
      { file: "pnpm-lock.yaml", line: 1, text: `# built for ${word}` }
    ]);
  });
});

describe("this repository", () => {
  it("has no forbidden names in its tracked files, including the check itself", () => {
    expect(findNames(root)).toEqual([]);
  });
});
