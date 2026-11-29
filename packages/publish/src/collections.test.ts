import { describe, expect, it } from "vitest";

import {
  CountingBlobStore,
  MemoryBlobStore,
  commitSourceTree,
  readOutputFile,
  readOutputManifest,
  type BlobStore
} from "@flagstage/storage";

import { materializeOutput } from "./materialize";

const text = new TextEncoder();
const decode = new TextDecoder();
const SITE = "site";

async function snapshotOf(store: BlobStore, id: string, files: Record<string, string>) {
  const storagePrefix = `snapshots/${SITE}/${id}/`;
  await commitSourceTree(store, {
    siteId: SITE,
    storagePrefix,
    parent: null,
    files: new Map(Object.entries(files).map(([path, body]) => [path, text.encode(body)]))
  });
  return storagePrefix;
}

async function built(store: BlobStore, prefix: string, key: string): Promise<string> {
  const manifest = await readOutputManifest(store, prefix);
  const object = manifest ? await readOutputFile(store, prefix, manifest, key) : null;
  return object ? decode.decode(object.body) : "";
}

const story = (n: number, headline = `Story ${n}`, body = `Body ${n}`) =>
  `<html><head><script type="application/ld+json">${JSON.stringify({
    "@type": "Article",
    headline,
    datePublished: `2026-03-${String(n).padStart(2, "0")}`
  })}</script></head><body><h1>${headline}</h1><p>${body}</p></body></html>`;

function site(count: number, extra: Record<string, string> = {}): Record<string, string> {
  const files: Record<string, string> = {
    ".flagstage/collections.json": JSON.stringify({
      version: 1,
      collections: { latest: { where: "type=article", limit: 2 } }
    }),
    "index.html":
      '<body><!--#collection name="latest" --><a href="{{url}}">{{title}}</a>;<!--#collection /--></body>'
  };
  for (let n = 1; n <= count; n += 1) files[`news/${n}/index.html`] = story(n);
  return { ...files, ...extra };
}

describe("publish with collection blocks", () => {
  it("builds the hub from the content index, and an edit rebuilds only what it reaches", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const before = await snapshotOf(store, "a", site(30));
    const first = await materializeOutput({ store, siteId: SITE, storagePrefix: before });
    expect(first.incremental).toBe(false);
    expect(await built(store, before, "index.html")).toBe(
      '<body><a href="/news/30/">Story 30</a>;<a href="/news/29/">Story 29</a>;</body>'
    );

    const quiet = await snapshotOf(
      store,
      "b",
      site(30, { "news/3/index.html": story(3, undefined, "Reworded") })
    );
    store.reset();
    const second = await materializeOutput({
      store,
      siteId: SITE,
      storagePrefix: quiet,
      previousStoragePrefix: before
    });
    expect(second.incremental).toBe(true);
    expect(second.diff.changed).toEqual(["news/3/index.html"]);
    expect(store.counts.get).toBeLessThan(10);

    const loud = await snapshotOf(
      store,
      "c",
      site(30, {
        "news/3/index.html": story(3, undefined, "Reworded"),
        "news/29/index.html": story(29, "Retitled")
      })
    );
    const third = await materializeOutput({
      store,
      siteId: SITE,
      storagePrefix: loud,
      previousStoragePrefix: quiet
    });
    expect(third.incremental).toBe(true);
    expect(third.diff.changed).toEqual(["index.html", "news/29/index.html"]);
    expect(await built(store, loud, "index.html")).toContain('<a href="/news/29/">Retitled</a>');

    const whole = await snapshotOf(
      store,
      "d",
      site(30, {
        "news/3/index.html": story(3, undefined, "Reworded"),
        "news/29/index.html": story(29, "Retitled")
      })
    );
    const wholeBuild = await materializeOutput({ store, siteId: SITE, storagePrefix: whole });
    expect(third.manifest.files).toEqual(wholeBuild.manifest.files);
  });
});
