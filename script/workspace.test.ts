import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { filesNamingScopedPackages } from "./lib/workspace.mjs";

describe("filesNamingScopedPackages", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "flagstage-example-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function write(path: string, text: string) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }

  it("finds an @flagstage/* name in any source file, not only under src/", () => {
    write("src/main.ts", 'import { buildSite } from "flagstage/sitebuild";\n');
    write("src/register.ts", 'import { registerImporter } from "@flagstage/importer";\n');
    write("plugins/board.mjs", '/** @type {import("@flagstage/plugins").PluginModule} */\n');
    write("README.md", "Depends on flagstage, which installs @flagstage/core.\n");
    write("node_modules/@flagstage/core/index.js", 'export * from "@flagstage/db";\n');
    write("dist/src/register.js", 'import "@flagstage/importer";\n');

    expect(filesNamingScopedPackages(dir).sort()).toEqual(
      [join(dir, "plugins", "board.mjs"), join(dir, "src", "register.ts")].sort()
    );
  });
});
