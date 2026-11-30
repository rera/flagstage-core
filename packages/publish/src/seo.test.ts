import { describe, expect, it } from "vitest";

import { PLUGINS_PATH } from "@flagstage/plugins";
import {
  MemoryBlobStore,
  commitSourceTree,
  outputObjectKey,
  readOutputManifest,
  snapshotPrefix,
  type SourceManifest
} from "@flagstage/storage";

import { materializeOutput } from "./materialize";

const SITE = "site-seo";
const ORIGIN = "https://www.example.com";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PARAGRAPH =
  "The harbor opens at six every morning, and the first ferry leaves for the island at seven sharp.";

const page = (heading: string) =>
  `<!doctype html><html lang="en"><head></head><body><h1>${heading}</h1><p>${PARAGRAPH}</p></body></html>`;

type Files = Record<string, string>;

async function publish(
  store: MemoryBlobStore,
  id: string,
  files: Files,
  parent?: { manifest: SourceManifest; prefix: string }
) {
  const prefix = snapshotPrefix(SITE, id);
  const tree = new Map(Object.entries(files).map(([path, body]) => [path, encoder.encode(body)]));
  const committed = await commitSourceTree(store, {
    siteId: SITE,
    storagePrefix: prefix,
    parent: parent?.manifest ?? null,
    files: tree
  });
  const built = await materializeOutput({
    store,
    siteId: SITE,
    storagePrefix: prefix,
    previousStoragePrefix: parent?.prefix ?? null
  });
  const manifest = await readOutputManifest(store, prefix);
  if (!manifest) throw new Error("No output manifest.");
  const text = async (key: string) => {
    const object = await store.get(outputObjectKey(prefix, manifest, key));
    return decoder.decode(object?.body ?? new Uint8Array());
  };
  return { built, manifest, prefix, source: committed.manifest, text };
}

const count = (xml: string) => (xml.match(/<loc>/g) ?? []).length;

const config = (settings: Record<string, unknown>) =>
  JSON.stringify({ version: 1, plugins: { seo: { enabled: true, settings } } });

describe("publish gives every site its SEO defaults", () => {
  it("fills the head of a site that never set anything up, and writes no sitemap it cannot make absolute", async () => {
    const store = new MemoryBlobStore();
    const out = await publish(store, "a", { "index.html": page("Acme Harbor") });
    const html = await out.text("index.html");
    expect(html).toContain("<title>Acme Harbor</title>");
    expect(html).toContain(`<meta name="description" content="${PARAGRAPH}">`);
    expect(out.manifest.files["sitemap.xml"]).toBeUndefined();
  });

  it("publishes a sitemap for 20,000 pages, and an edit changes only the pages it reaches and the sitemap", async () => {
    const store = new MemoryBlobStore();
    const files: Files = { [PLUGINS_PATH]: config({ origin: ORIGIN }), "index.html": page("Home") };
    for (let i = 0; i < 20_000; i += 1) files[`entries/${i}.html`] = page(`Entry ${i}`);
    const started = performance.now();
    const first = await publish(store, "a", files);
    expect(first.built.incremental).toBe(false);
    expect(count(await first.text("sitemap.xml"))).toBe(20_001);
    expect(await first.text("robots.txt")).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    expect(await first.text("entries/7.html")).toContain(
      `<link rel="canonical" href="${ORIGIN}/entries/7.html">`
    );
    expect(performance.now() - started).toBeLessThan(120_000);

    const second = await publish(
      store,
      "b",
      {
        ...files,
        "entries/new.html": page("A new entry"),
        "entries/7.html": page("Seven, renamed")
      },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(second.built.incremental).toBe(true);
    expect(second.built.diff.changed).toEqual([
      "entries/7.html",
      "entries/new.html",
      "sitemap.xml"
    ]);
    expect(second.built.diff.removed).toEqual([]);
    const sitemap = await second.text("sitemap.xml");
    expect(count(sitemap)).toBe(20_002);
    expect(sitemap).toContain(`<loc>${ORIGIN}/entries/new.html</loc>`);
    expect(await second.text("entries/7.html")).toContain("<title>Seven, renamed</title>");
  });

  it("keeps a site's old settings working: its own groupBy still writes an index", async () => {
    const store = new MemoryBlobStore();
    const out = await publish(store, "a", {
      [PLUGINS_PATH]: config({ origin: ORIGIN, groupBy: "path", news: false }),
      "index.html": page("Home"),
      "story/one/index.html": page("One")
    });
    expect(await out.text("sitemap.xml")).toContain("<sitemapindex");
    expect(await out.text("sitemap-story.xml")).toContain(`<loc>${ORIGIN}/story/one/</loc>`);
  });
});
