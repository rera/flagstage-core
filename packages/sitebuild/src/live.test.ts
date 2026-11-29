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

function post(n: number) {
  const at = new Date(Date.UTC(2026, 5, 1, 12, 0, n)).toISOString();
  const ld = JSON.stringify({ "@type": "BlogPosting", headline: `Update ${n}`, datePublished: at });
  return `<!doctype html><html><head><title>Update ${n}</title><script type="application/ld+json">${ld}</script></head><body><article><h1>Update ${n}</h1><p>Body ${n}</p></article></body></html>`;
}

describe("live collections in a site build", () => {
  it("a new post changes the post, the feed head, and at most one new segment", () => {
    const root = mkdtempSync(join(tmpdir(), "sitebuild-live-"));
    roots.push(root);
    const src = join(root, "src");
    write(src, "index.html", "<html><head><title>Home</title></head><body>Home</body></html>");
    write(
      src,
      "live/final/index.html",
      '<html><head><title>Live</title></head><body><section data-flagstage-live="final"></section></body></html>'
    );
    write(
      src,
      ".flagstage/plugins.json",
      JSON.stringify({
        version: 1,
        plugins: {
          live: { enabled: true, settings: { collections: [{ id: "final", pageSize: 4 }] } }
        }
      })
    );
    for (let n = 1; n <= 9; n += 1) write(src, `live/final/p${n}.html`, post(n));

    let previous = buildSite({ sourceDir: src, outputDir: join(root, "out-0") });
    expect(Object.keys(previous.manifest.files)).toContain("live/final/posts.json");
    expect(Object.keys(previous.manifest.files)).toContain("_flagstage/islands.js");

    for (let n = 10; n <= 14; n += 1) {
      write(src, `live/final/p${n}.html`, post(n));
      const next = buildSite({
        sourceDir: src,
        outputDir: join(root, `out-${n}`),
        previous: { files: previous.manifest.files }
      });
      const changed = [...next.diff.changed].sort();
      expect(changed).toContain(`live/final/p${n}.html`);
      expect(changed).toContain("live/final/posts.json");
      expect(
        changed.filter((path) => path.startsWith("live/final/posts/")).length
      ).toBeLessThanOrEqual(1);
      expect(changed.length).toBeLessThanOrEqual(3);
      expect(next.diff.removed).toEqual([]);
      previous = next;
    }
  });
});
