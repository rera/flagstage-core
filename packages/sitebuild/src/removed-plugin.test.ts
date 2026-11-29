import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import "@flagstage/plugins";

import { buildSite } from "./index";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function write(root: string, rel: string, body: string) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
}

describe("a saved plugins.json that names a plugin Core no longer ships", () => {
  it("builds the site as if the entry were absent", () => {
    const root = mkdtempSync(join(tmpdir(), "sitebuild-removed-"));
    roots.push(root);
    const src = join(root, "src");
    write(src, "index.html", "<html><head><title>Home</title></head><body>Home</body></html>");
    write(
      src,
      "live/final/index.html",
      '<html><head><title>Live</title></head><body><section data-flagstage-live="final"></section></body></html>'
    );
    const build = (name: string) =>
      buildSite({ sourceDir: src, outputDir: join(root, name) }).manifest.files;

    const without = build("out-without");
    write(
      src,
      ".flagstage/plugins.json",
      JSON.stringify({
        version: 1,
        plugins: {
          live: { enabled: true, settings: { collections: [{ id: "final" }] }, source: "manual" }
        }
      })
    );
    const withEntry = build("out-with");

    expect(Object.keys(withEntry)).not.toContain("live/final/posts.json");
    expect(withEntry).toEqual(without);
  });
});
