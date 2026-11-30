import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { buildSite } from "./build";
import { buildIncremental } from "./incremental";
import type { BuildIndex, BuildManifest } from "./types";

const root = mkdtempSync(join(tmpdir(), "flagstage-seo-core-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let runs = 0;

const ORIGIN = "https://www.example.com";
const PARAGRAPH =
  "The harbor opens at six every morning, and the first ferry leaves for the island at seven sharp.";

const page = (heading: string) =>
  `<!doctype html><html lang="en"><head></head><body><h1>${heading}</h1><p>${PARAGRAPH}</p></body></html>`;

const config = (settings: Record<string, unknown>) =>
  JSON.stringify({ version: 1, plugins: { seo: { enabled: true, settings } } });

type Tree = Record<string, string>;
type State = { manifest: BuildManifest; index: BuildIndex; out: string };

function build(tree: Tree): State {
  runs += 1;
  const dir = join(root, `run-${runs}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  for (const [path, body] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, "src", path)), { recursive: true });
    writeFileSync(join(dir, "src", path), body);
  }
  const out = join(dir, "out");
  const built = buildSite({ sourceDir: join(dir, "src"), outputDir: out });
  return { manifest: built.manifest, index: built.index, out };
}

const read = (state: State, path: string) => readFileSync(join(state.out, path), "utf8");
const count = (xml: string) => (xml.match(/<loc>/g) ?? []).length;

describe("SEO in a site build, with nothing set", () => {
  it("gives every page a title, description, and share tags, and adds no file or rule", () => {
    const state = build({
      "index.html": page("Acme Harbor"),
      "visit/index.html": page("Visit")
    });
    const html = read(state, "visit/index.html");
    expect(html).toContain("<title>Visit</title>");
    expect(html).toContain(`<meta name="description" content="${PARAGRAPH}">`);
    expect(html).toContain('<meta property="og:title" content="Visit">');
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).not.toContain("canonical");
    expect(existsSync(join(state.out, "sitemap.xml"))).toBe(false);
    expect(existsSync(join(state.out, "robots.txt"))).toBe(false);
    expect(existsSync(join(state.out, "_flagstage/edge.json"))).toBe(false);
  });

  it("does the whole job once the live address is set, in a build of any single page's size", () => {
    const state = build({
      ".flagstage/plugins.json": config({ origin: ORIGIN }),
      "index.html": page("Acme Harbor"),
      "visit/index.html": page("Visit")
    });
    expect(read(state, "visit/index.html")).toContain(
      `<link rel="canonical" href="${ORIGIN}/visit/">`
    );
    expect(read(state, "sitemap.xml")).toContain(`<loc>${ORIGIN}/visit/</loc>`);
    expect(read(state, "robots.txt")).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    expect(JSON.parse(read(state, "_flagstage/edge.json")).rules).toEqual([
      expect.objectContaining({ name: "X-Robots-Tag", unlessHosts: ["www.example.com"] })
    ]);
  });
});

describe("SEO in a site build of 20,000 pages", () => {
  const SECTIONS = ["news", "events", "guides", "people"];
  const tree = (settings: Record<string, unknown>): Tree => {
    const files: Tree = {
      ".flagstage/plugins.json": config({ origin: ORIGIN, ...settings }),
      "index.html": page("Acme Harbor")
    };
    for (let i = 0; i < 20_000; i += 1) {
      files[`${SECTIONS[i % SECTIONS.length]}/entry-${i}.html`] = page(`Entry ${i}`);
    }
    return files;
  };

  it("writes one sitemap.xml that lists every page", () => {
    const started = performance.now();
    const state = build(tree({}));
    const sitemap = read(state, "sitemap.xml");
    expect(sitemap).toContain("<urlset");
    expect(count(sitemap)).toBe(20_001);
    expect(sitemap).toContain(`<loc>${ORIGIN}/guides/entry-2.html</loc>`);
    expect(read(state, "guides/entry-2.html")).toContain(
      `<link rel="canonical" href="${ORIGIN}/guides/entry-2.html">`
    );
    expect(performance.now() - started).toBeLessThan(60_000);
  });

  it("writes a sitemap index with a file per section when asked, covering every page once", () => {
    const state = build(tree({ groupBy: "path" }));
    const index = read(state, "sitemap.xml");
    expect(index).toContain("<sitemapindex");
    const children = [...index.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1] ?? "");
    expect(children).toEqual(
      ["events", "guides", "news", "pages", "people"].map((name) => `${ORIGIN}/sitemap-${name}.xml`)
    );
    const total = children.reduce(
      (sum, child) => sum + count(read(state, child.slice(ORIGIN.length + 1))),
      0
    );
    expect(total).toBe(20_001);
  });
});

describe("SEO in an incremental build", () => {
  it("updates the sitemap and the pages exactly as a full build would", async () => {
    const before: Tree = {
      ".flagstage/plugins.json": config({ origin: ORIGIN }),
      "index.html": page("Acme Harbor"),
      "a/index.html": page("A"),
      "b/index.html": page("B")
    };
    const first = build(before);
    const after: Tree = {
      ...before,
      "c/index.html": page("C"),
      "a/index.html": `<!doctype html><html><head><meta name="robots" content="noindex"></head><body><h1>A</h1></body></html>`
    };
    delete after["b/index.html"];
    const result = await buildIncremental({
      previous: { manifest: first.manifest, index: first.index },
      changed: ["c/index.html", "a/index.html"],
      removed: ["b/index.html"],
      paths: new Set(Object.keys(after)),
      read: async (path) => {
        const body = after[path];
        return body === undefined ? null : Buffer.from(body);
      }
    });
    const whole = build(after);
    expect(result).not.toBeNull();
    expect(result?.manifest.files).toEqual(whole.manifest.files);
    expect(result?.index).toEqual(whole.index);
    const sitemap = Buffer.from(result?.outputs.get("sitemap.xml") ?? new Uint8Array()).toString();
    expect(sitemap).toContain(`<loc>${ORIGIN}/c/</loc>`);
    expect(sitemap).not.toContain(`${ORIGIN}/a/`);
    expect(sitemap).not.toContain(`${ORIGIN}/b/`);
  });
});
