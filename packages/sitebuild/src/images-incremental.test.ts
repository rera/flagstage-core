import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { buildSite } from "./build";
import { buildIncremental } from "./incremental";
import type { BuildIndex, BuildManifest } from "./types";

type Tree = Record<string, string>;
type State = { manifest: BuildManifest; index: BuildIndex };

const root = mkdtempSync(join(tmpdir(), "flagstage-images-incremental-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let runs = 0;

function full(tree: Tree): State {
  runs += 1;
  const dir = join(root, `run-${runs}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  for (const [path, body] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, "src", path)), { recursive: true });
    writeFileSync(join(dir, "src", path), body);
  }
  const built = buildSite({ sourceDir: join(dir, "src"), outputDir: join(dir, "out") });
  return { manifest: built.manifest, index: built.index };
}

async function incremental(before: Tree, after: Tree, previous: State) {
  return buildIncremental({
    previous,
    changed: Object.keys(after).filter((path) => before[path] !== after[path]),
    removed: Object.keys(before).filter((path) => !(path in after)),
    paths: new Set(Object.keys(after)),
    read: async (path) => (after[path] === undefined ? null : Buffer.from(after[path]))
  });
}

const ASSETS = JSON.stringify({
  version: 1,
  urls: {},
  files: {
    "/assets/hosted/a/photo.jpg": {
      sha256: "a".repeat(64),
      bytes: 10,
      contentType: "image/jpeg",
      width: 1200,
      height: 800
    }
  }
});

function page(n: number, extra = ""): string {
  return `<html><body><h1>Page ${n}</h1>${extra}<img src="/assets/hosted/a/photo.jpg" alt="Photo"></body></html>`;
}

function tree(): Tree {
  return {
    ".flagstage/plugins.json": JSON.stringify({
      version: 1,
      plugins: { images: { enabled: true, settings: {} } }
    }),
    ".flagstage/assets.json": ASSETS,
    "index.html": page(0),
    "a/index.html": page(1),
    "b/index.html": page(2)
  };
}

describe("Images in an incremental build", () => {
  it("gives a rebuilt page the same dimensions a full build does", async () => {
    const before = tree();
    const previous = full(before);
    const after = { ...before, "a/index.html": page(1, "<p>Edited</p>") };
    const result = await incremental(before, after, previous);
    expect(result).not.toBeNull();
    const whole = full(after);
    expect(result?.manifest.files).toEqual(whole.manifest.files);
    const rebuilt = result?.outputs.get("a/index.html")?.toString("utf8") ?? "";
    expect(rebuilt).toContain('width="1200" height="800"');
  });

  it("builds the whole site when the asset map changes", async () => {
    const before = tree();
    const previous = full(before);
    const after = {
      ...before,
      ".flagstage/assets.json": ASSETS.replace('"width":1200', '"width":600')
    };
    expect(await incremental(before, after, previous)).toBeNull();
  });
});
