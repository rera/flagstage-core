import { describe, expect, it } from "vitest";

import {
  CountingBlobStore,
  MemoryBlobStore,
  blobPrefix,
  commitSourceTree,
  contentTypeForKey,
  manifestKey,
  outputPrefix,
  readOutputFile,
  readOutputManifest,
  sourcePrefix,
  type BlobStore
} from "@flagstage/storage";

import { invalidateLive, invalidationPaths } from "./invalidate";
import { ensureOutput, materializeOutput } from "./materialize";

const text = new TextEncoder();
const decode = new TextDecoder();
const SITE = "site";

function tree(entries: Record<string, string>): Map<string, Uint8Array> {
  return new Map(Object.entries(entries).map(([path, body]) => [path, text.encode(body)]));
}

async function snapshotOf(store: BlobStore, id: string, files: Record<string, string>) {
  const storagePrefix = `snapshots/${SITE}/${id}/`;
  await commitSourceTree(store, {
    siteId: SITE,
    storagePrefix,
    parent: null,
    files: tree(files)
  });
  return storagePrefix;
}

async function built(store: BlobStore, prefix: string, key: string): Promise<string> {
  const manifest = await readOutputManifest(store, prefix);
  if (!manifest) return "";
  const object = await readOutputFile(store, prefix, manifest, key);
  return object ? decode.decode(object.body) : "";
}

describe("publish output", () => {
  it("stores a plain page once, shared with its source, and writes no out/ tree", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = await snapshotOf(store, "first", {
      "index.html": "<p>Plain</p>",
      "assets/a.css": "body{}"
    });
    store.reset();
    const result = await materializeOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(result.diff.changed).toEqual(["assets/a.css", "index.html"]);
    expect(result.diff.unchanged).toEqual([]);
    expect(result.diff.removed).toEqual([]);
    expect(store.puts).toEqual([manifestKey(prefix)]);
    expect(store.counts.copy).toBe(0);
    expect(store.counts.delete).toBe(0);
    const manifest = await readOutputManifest(store, prefix);
    expect(manifest?.blobs).toBe(blobPrefix(SITE));
    const out = await readOutputFile(store, prefix, manifest ?? { files: {} }, "index.html");
    expect(out?.contentType).toContain("text/html");
    expect(decode.decode(out?.body)).toBe("<p>Plain</p>");
    expect(await store.list(outputPrefix(prefix))).toEqual([]);
  });

  it("stitches an include into the output and does not publish the fragment", async () => {
    const store = new MemoryBlobStore();
    const prefix = await snapshotOf(store, "include", {
      "index.html": '<!--#include virtual="/_inc/header.html" -->\n<p>Body</p>',
      "_inc/header.html": "<header>Park header</header>"
    });
    await materializeOutput({ store, siteId: SITE, storagePrefix: prefix });
    const page = await built(store, prefix, "index.html");
    expect(page).toContain("Park header");
    expect(page).toContain("<p>Body</p>");
    expect(page).not.toContain("<!--#include");
    const manifest = await readOutputManifest(store, prefix);
    expect(Object.keys(manifest?.files ?? {})).toEqual(["index.html"]);
  });

  it("uploads only built files the pool lacks, and copies and deletes nothing", async () => {
    const base = new MemoryBlobStore();
    const store = new CountingBlobStore(base);
    const include = '<!--#include virtual="/_inc/header.html" -->';
    const previous = await snapshotOf(store, "prev", {
      "index.html": `${include}<p>v1</p>`,
      "about/index.html": `${include}<p>About</p>`,
      "assets/a.css": "body{}",
      "_inc/header.html": "<header>One</header>"
    });
    await materializeOutput({ store, siteId: SITE, storagePrefix: previous });
    const next = await snapshotOf(store, "next", {
      "index.html": `${include}<p>v2</p>`,
      "assets/a.css": "body{}",
      "_inc/header.html": "<header>One</header>"
    });
    store.reset();
    const result = await materializeOutput({
      store,
      siteId: SITE,
      storagePrefix: next,
      previousStoragePrefix: previous
    });
    expect(result.diff.changed).toEqual(["index.html"]);
    expect(result.diff.unchanged).toEqual(["assets/a.css"]);
    expect(result.diff.removed).toEqual(["about/index.html"]);
    expect(store.puts).toHaveLength(2);
    expect(store.puts).toContain(manifestKey(next));
    expect(store.counts.copy).toBe(0);
    expect(store.counts.delete).toBe(0);
    expect(await built(store, next, "index.html")).toContain("<p>v2</p>");
    expect(await built(store, next, "assets/a.css")).toBe("body{}");
    expect(await built(store, next, "about/index.html")).toBe("");
    expect(await built(store, previous, "about/index.html")).toContain("<p>About</p>");
  });

  it("does not upload again when the same snapshot is built twice", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = await snapshotOf(store, "twice", {
      "index.html": '<!--#include virtual="/_inc/header.html" --><p>Home</p>',
      "_inc/header.html": "<header>H</header>"
    });
    await materializeOutput({ store, siteId: SITE, storagePrefix: prefix });
    store.reset();
    await materializeOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(store.puts).toEqual([manifestKey(prefix)]);
  });

  it("uploads every built file the first time on top of a snapshot built before shared outputs", async () => {
    const base = new MemoryBlobStore();
    const store = new CountingBlobStore(base);
    const include = '<!--#include virtual="/_inc/header.html" -->';
    const previous = await snapshotOf(store, "old", {
      "index.html": `${include}<p>v1</p>`,
      "_inc/header.html": "<header>H</header>"
    });
    await base.put(
      `${outputPrefix(previous)}index.html`,
      text.encode("<header>H</header><p>v1</p>")
    );
    await base.put(
      manifestKey(previous),
      text.encode(JSON.stringify({ files: { "index.html": "0".repeat(64) } }))
    );
    const next = await snapshotOf(store, "new", {
      "index.html": `${include}<p>v1</p>`,
      "_inc/header.html": "<header>H</header>"
    });
    store.reset();
    await materializeOutput({
      store,
      siteId: SITE,
      storagePrefix: next,
      previousStoragePrefix: previous
    });
    expect(store.puts.filter((key) => key.startsWith(blobPrefix(SITE)))).toHaveLength(1);
    expect(await built(store, next, "index.html")).toBe("<header>H</header><p>v1</p>");
  });

  it("builds a snapshot stored with files at the prefix root and leaves those files in place", async () => {
    const store = new MemoryBlobStore();
    const prefix = `snapshots/${SITE}/legacy/`;
    await store.put(
      `${prefix}index.html`,
      text.encode("<p>Legacy</p>"),
      "text/html; charset=utf-8"
    );
    await materializeOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(decode.decode((await store.get(`${sourcePrefix(prefix)}index.html`))?.body)).toBe(
      "<p>Legacy</p>"
    );
    expect(await built(store, prefix, "index.html")).toBe("<p>Legacy</p>");
    expect(decode.decode((await store.get(`${prefix}index.html`))?.body)).toBe("<p>Legacy</p>");
    expect(await store.get(manifestKey(prefix))).toBeTruthy();
  });

  it("builds only a snapshot that has no output yet", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = await snapshotOf(store, "lazy", { "index.html": "<p>Home</p>" });
    const first = await ensureOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(Object.keys(first.files)).toEqual(["index.html"]);
    store.reset();
    const again = await ensureOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(again).toEqual(first);
    expect(store.counts.put).toBe(0);
    expect(store.counts.list).toBe(0);
  });

  it("reads the content type of an output from its path", async () => {
    const store = new MemoryBlobStore();
    const prefix = await snapshotOf(store, "types", {
      "index.html": "<p>Home</p>",
      "assets/a.css": "body{}",
      "img/logo.png": "png"
    });
    await materializeOutput({ store, siteId: SITE, storagePrefix: prefix });
    const manifest = (await readOutputManifest(store, prefix)) ?? { files: {} };
    for (const key of ["index.html", "assets/a.css", "img/logo.png"]) {
      const object = await readOutputFile(store, prefix, manifest, key);
      expect(object?.contentType).toBe(contentTypeForKey(key));
    }
    expect(await readOutputFile(store, prefix, manifest, "nope.html")).toBeNull();
  });
});

describe("CDN invalidation", () => {
  it("names changed and removed keys under the live prefix and skips unchanged ones", async () => {
    const sent: string[][] = [];
    await invalidateLive({
      distributionId: "EDIST",
      sync: {
        publicPrefix: "live/site/",
        changed: ["index.html", "assets/new.css"],
        removed: ["about/index.html"],
        first: false,
        populated: true
      },
      send: async (input) => {
        sent.push(input.paths);
      }
    });
    const paths = sent.flat();
    expect(paths).toContain("/live/site/index.html");
    expect(paths).toContain("/live/site/about/index.html");
    expect(paths).toContain("/live/site/assets/new.css");
    expect(paths).toContain("/");
    expect(paths).toContain("/about/");
    expect(paths.some((path) => path.includes("untouched"))).toBe(false);
  });

  it("sends nothing when nothing changed or no distribution is set", async () => {
    const sent: string[][] = [];
    const send = async (input: { paths: string[] }) => {
      sent.push(input.paths);
    };
    await invalidateLive({
      distributionId: "EDIST",
      sync: { publicPrefix: "live/site/", changed: [], removed: [], first: false, populated: true },
      send
    });
    await invalidateLive({
      sync: {
        publicPrefix: "live/site/",
        changed: ["index.html"],
        removed: [],
        first: false,
        populated: true
      },
      send
    });
    expect(sent).toEqual([]);
  });

  it("skips the first write into an empty live prefix, where nothing is cached yet", async () => {
    const sent: string[][] = [];
    const send = async (input: { paths: string[] }) => {
      sent.push(input.paths);
    };
    await invalidateLive({
      distributionId: "EDIST",
      sync: {
        publicPrefix: "live/site/",
        changed: ["index.html"],
        removed: [],
        first: true,
        populated: false
      },
      send
    });
    expect(sent).toEqual([]);
    await invalidateLive({
      distributionId: "EDIST",
      sync: {
        publicPrefix: "live/site/",
        changed: ["index.html"],
        removed: [],
        first: true,
        populated: true
      },
      send
    });
    expect(sent.flat()).toContain("/live/site/index.html");
  });

  it("builds visitor and origin paths for a key", () => {
    expect(invalidationPaths("live/site/", ["news/index.html"])).toEqual([
      "/live/site/news/index.html",
      "/news",
      "/news/",
      "/news/index.html"
    ]);
  });

  it("uses per-file paths at 500 changed files and /* above that", () => {
    const prefix = "live/site/";
    const atLimit = Array.from({ length: 500 }, (_, index) => `files/${index}.txt`);
    const over = [...atLimit, "files/500.txt"];
    const limited = invalidationPaths(prefix, atLimit);
    expect(limited).not.toContain("/*");
    expect(limited).toContain("/files/0.txt");
    expect(limited).toContain("/live/site/files/499.txt");
    expect(invalidationPaths(prefix, over)).toEqual(["/*"]);
  });

  it("sends /* when a sync changes more than 500 files", async () => {
    const sent: string[][] = [];
    await invalidateLive({
      distributionId: "EDIST",
      sync: {
        publicPrefix: "live/site/",
        changed: Array.from({ length: 501 }, (_, index) => `f${index}.txt`),
        removed: [],
        first: false,
        populated: true
      },
      send: async (input) => {
        sent.push(input.paths);
      }
    });
    expect(sent).toEqual([["/*"]]);
  });
});
