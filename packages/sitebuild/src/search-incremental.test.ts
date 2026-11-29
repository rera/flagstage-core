import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { NATIVE_INDEX_PATH, RECORDS_PATH } from "@flagstage/plugins";
import { afterAll, describe, expect, it } from "vitest";

import { buildSite } from "./build";
import { buildIncremental } from "./incremental";
import type { BuildIndex, BuildManifest } from "./types";

type Tree = Record<string, string>;
type State = { manifest: BuildManifest; index: BuildIndex };

const root = mkdtempSync(join(tmpdir(), "flagstage-search-incremental-"));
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

function page(n: number, extra = ""): string {
  return `<html><body><h1>Page ${n}</h1>${extra}<p>Some searchable text for page ${n}.</p></body></html>`;
}

function tree(provider: "native" | "algolia"): Tree {
  const settings =
    provider === "algolia"
      ? { provider, algoliaAppId: "ABCDEFGH12", algoliaIndex: "site", dryRun: true }
      : { provider };
  return {
    ".flagstage/plugins.json": JSON.stringify({
      version: 1,
      plugins: { search: { enabled: true, settings } }
    }),
    "index.html": page(0, "<!--#search -->"),
    "a/index.html": page(1),
    "b/index.html": page(2)
  };
}

const edits: Array<[string, (files: Tree) => void]> = [
  ["a page edited", (t) => (t["a/index.html"] = page(1, "<p>Edited words</p>"))],
  ["a page added", (t) => (t["c/index.html"] = page(3))],
  ["a page removed", (t) => delete t["b/index.html"]],
  [
    "a page marked noindex",
    (t) =>
      (t["b/index.html"] =
        '<html><head><meta name="robots" content="noindex"></head><body><h1>Page 2</h1></body></html>')
  ],
  [
    "the page with the search box edited",
    (t) => (t["index.html"] = page(0, "<!--#search --><p>New</p>"))
  ]
];

describe.each(["native", "algolia"] as const)("Search in an incremental build (%s)", (provider) => {
  it.each(edits)("matches a full build after %s", async (_name, edit) => {
    const before = tree(provider);
    const previous = full(before);
    const after = { ...before };
    edit(after);
    const result = await incremental(before, after, previous);
    expect(result).not.toBeNull();
    const whole = full(after);
    expect(Object.keys(whole.manifest.files)).toContain(
      provider === "native" ? NATIVE_INDEX_PATH : RECORDS_PATH
    );
    expect(result?.manifest.files).toEqual(whole.manifest.files);
    expect(result?.index).toEqual(whole.index);
  });
});
