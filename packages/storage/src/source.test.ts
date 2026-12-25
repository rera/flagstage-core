import { describe, expect, it } from "vitest";

import { CountingBlobStore, MemoryBlobStore } from "./memory-store";
import { blobKey, blobPrefix, snapshotPrefix, sourceManifestKey, sourcePrefix } from "./paths";
import {
  commitSourceDelta,
  commitSourceTree,
  forEachSourceFile,
  hashBytes,
  loadSourceManifest,
  openSource,
  parseSourceManifest,
  readSourceFiles,
  readSourceManifest
} from "./source";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function tree(entries: Record<string, string>): Map<string, Uint8Array> {
  return new Map(Object.entries(entries).map(([path, text]) => [path, encoder.encode(text)]));
}

function texts(files: Map<string, Uint8Array>): Record<string, string> {
  return Object.fromEntries([...files].map(([path, body]) => [path, decoder.decode(body)]));
}

const SITE = "site-1";

describe("content-addressed source", () => {
  it("stores each distinct file once and lists every path in the manifest", async () => {
    const store = new MemoryBlobStore();
    const prefix = snapshotPrefix(SITE, "a");
    const committed = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: null,
      files: tree({
        "index.html": "<p>Home</p>",
        "about/index.html": "<p>About</p>",
        "copy.html": "<p>Home</p>"
      })
    });
    expect(committed.fileCount).toBe(3);
    expect(committed.uploaded).toBe(2);
    expect(committed.bytes).toBe("<p>Home</p>".length * 2 + "<p>About</p>".length);
    const blobs = (await store.list(blobPrefix(SITE))).map((item) => item.key);
    expect(blobs).toHaveLength(2);
    expect(blobs).toContain(blobKey(blobPrefix(SITE), hashBytes(encoder.encode("<p>Home</p>"))));
    expect(texts(await readSourceFiles(store, prefix))).toEqual({
      "about/index.html": "<p>About</p>",
      "copy.html": "<p>Home</p>",
      "index.html": "<p>Home</p>"
    });
    expect(await store.get(`${sourcePrefix(prefix)}index.html`)).toBeNull();
  });

  it("uploads only the files that changed, and the manifest", async () => {
    const inner = new MemoryBlobStore();
    const store = new CountingBlobStore(inner);
    const first = snapshotPrefix(SITE, "a");
    const base = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: first,
      parent: null,
      files: tree({ "index.html": "one", "a.html": "a", "b.html": "b", "c.html": "c" })
    });
    store.reset();
    const second = snapshotPrefix(SITE, "b");
    const edited = tree({ "index.html": "one", "a.html": "a2", "b.html": "b", "c.html": "c" });
    const next = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: second,
      parent: base.manifest,
      files: edited
    });
    expect(next.uploaded).toBe(1);
    expect(store.counts.put).toBe(2);
    expect(store.puts).toContain(sourceManifestKey(second));
    expect(store.counts.get).toBe(0);
    expect(store.counts.copy).toBe(0);
  });

  it("does not upload when only the manifest differs, such as a removed file", async () => {
    const inner = new MemoryBlobStore();
    const store = new CountingBlobStore(inner);
    const base = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: snapshotPrefix(SITE, "a"),
      parent: null,
      files: tree({ "index.html": "one", "gone.html": "bye" })
    });
    store.reset();
    const next = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: snapshotPrefix(SITE, "b"),
      parent: base.manifest,
      files: tree({ "index.html": "one" })
    });
    expect(next.uploaded).toBe(0);
    expect(store.counts.put).toBe(1);
    expect(Object.keys(next.manifest.files)).toEqual(["index.html"]);
  });

  it("keeps an older snapshot readable after later edits, so rollback is the older manifest", async () => {
    const store = new MemoryBlobStore();
    const a = snapshotPrefix(SITE, "a");
    const b = snapshotPrefix(SITE, "b");
    const c = snapshotPrefix(SITE, "c");
    const first = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: a,
      parent: null,
      files: tree({ "index.html": "v1", "old.html": "kept only in a" })
    });
    const second = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: b,
      parent: first.manifest,
      files: tree({ "index.html": "v2" })
    });
    await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: c,
      parent: second.manifest,
      files: tree({ "index.html": "v3", "new.html": "n" })
    });
    expect(texts(await readSourceFiles(store, a))).toEqual({
      "index.html": "v1",
      "old.html": "kept only in a"
    });
    expect(texts(await readSourceFiles(store, b))).toEqual({ "index.html": "v2" });
    expect(texts(await readSourceFiles(store, c))).toEqual({ "index.html": "v3", "new.html": "n" });
  });

  it("does not trust a parent from another site's blob pool", async () => {
    const store = new MemoryBlobStore();
    const other = await commitSourceTree(store, {
      siteId: "site-2",
      storagePrefix: snapshotPrefix("site-2", "a"),
      parent: null,
      files: tree({ "index.html": "shared bytes" })
    });
    const mine = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: snapshotPrefix(SITE, "a"),
      parent: other.manifest,
      files: tree({ "index.html": "shared bytes" })
    });
    expect(mine.uploaded).toBe(1);
    expect(texts(await readSourceFiles(store, snapshotPrefix(SITE, "a")))).toEqual({
      "index.html": "shared bytes"
    });
  });

  it("reads a snapshot stored as a src/ tree, and carries it over on the next commit", async () => {
    const store = new MemoryBlobStore();
    const legacy = snapshotPrefix(SITE, "legacy");
    await store.put(`${sourcePrefix(legacy)}index.html`, encoder.encode("old home"));
    await store.put(`${sourcePrefix(legacy)}_inc/header.html`, encoder.encode("old header"));
    expect(await readSourceManifest(store, legacy)).toBeNull();
    const source = await openSource(store, legacy);
    expect(source.manifest).toBeNull();
    expect([...source.refs.keys()].sort()).toEqual(["_inc/header.html", "index.html"]);
    expect(decoder.decode((await source.get("index.html"))?.body)).toBe("old home");

    const child = snapshotPrefix(SITE, "child");
    const first = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: child,
      parent: await readSourceManifest(store, legacy),
      files: tree({ "index.html": "new home", "_inc/header.html": "old header" })
    });
    expect(first.uploaded).toBe(2);
    const grandchild = snapshotPrefix(SITE, "grandchild");
    const second = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: grandchild,
      parent: first.manifest,
      files: tree({ "index.html": "newer home", "_inc/header.html": "old header" })
    });
    expect(second.uploaded).toBe(1);
    expect(texts(await readSourceFiles(store, legacy))).toEqual({
      "_inc/header.html": "old header",
      "index.html": "old home"
    });
  });

  it("copies a snapshot with files at the prefix root into src/ before reading it", async () => {
    const store = new MemoryBlobStore();
    const root = snapshotPrefix(SITE, "root");
    await store.put(`${root}index.html`, encoder.encode("root home"));
    await store.put(`${root}assets/logo.png`, new Uint8Array([1, 2, 3]));
    const files = await readSourceFiles(store, root);
    expect(texts(new Map([["index.html", files.get("index.html") ?? new Uint8Array()]]))).toEqual({
      "index.html": "root home"
    });
    expect([...files.keys()].sort()).toEqual(["assets/logo.png", "index.html"]);
    expect(await store.get(`${root}index.html`)).toBeTruthy();
  });

  it("finishes copying a root-layout snapshot into src/ after a copy that stopped part way", async () => {
    const store = new MemoryBlobStore();
    const root = snapshotPrefix(SITE, "root");
    await store.put(`${root}index.html`, encoder.encode("root home"));
    await store.put(`${root}about.html`, encoder.encode("root about"));
    await store.put(`${root}assets/logo.png`, new Uint8Array([1, 2, 3]));
    await store.copy(`${root}index.html`, `${sourcePrefix(root)}index.html`);
    const files = await readSourceFiles(store, root);
    expect([...files.keys()].sort()).toEqual(["about.html", "assets/logo.png", "index.html"]);
  });

  it("refuses a snapshot whose manifest is gone instead of reading it as an empty site", async () => {
    const store = new MemoryBlobStore();
    const prefix = snapshotPrefix(SITE, "a");
    await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: null,
      files: tree({ "index.html": "home" })
    });
    await store.put(`${prefix}out/index.html`, encoder.encode("home"));
    await store.delete(sourceManifestKey(prefix));
    await expect(readSourceFiles(store, prefix)).rejects.toThrow(/no source/);
  });

  it("refuses a blob whose bytes do not match the hash the manifest lists", async () => {
    const store = new MemoryBlobStore();
    const prefix = snapshotPrefix(SITE, "a");
    const committed = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: null,
      files: tree({ "index.html": "original" })
    });
    const entry = committed.manifest.files["index.html"];
    await store.put(
      blobKey(committed.manifest.blobs, entry?.hash ?? ""),
      encoder.encode("corrupt!")
    );
    await expect(readSourceFiles(store, prefix)).rejects.toThrow(/does not match/);
  });

  it("refuses to read a manifest it cannot parse instead of treating the site as empty", async () => {
    const store = new MemoryBlobStore();
    const prefix = snapshotPrefix(SITE, "bad");
    await store.put(sourceManifestKey(prefix), encoder.encode("{not json"));
    await expect(readSourceManifest(store, prefix)).rejects.toThrow(/unreadable/);
    await expect(readSourceFiles(store, prefix)).rejects.toThrow(/unreadable/);
  });

  it("fails loudly when a listed blob is missing", async () => {
    const store = new MemoryBlobStore();
    const prefix = snapshotPrefix(SITE, "a");
    const committed = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: null,
      files: tree({ "index.html": "home" })
    });
    const entry = committed.manifest.files["index.html"];
    await store.delete(blobKey(committed.manifest.blobs, entry?.hash ?? ""));
    await expect(readSourceFiles(store, prefix)).rejects.toThrow(/missing/);
  });

  it("rejects unsafe paths on write and in a stored manifest", async () => {
    const store = new MemoryBlobStore();
    await expect(
      commitSourceTree(store, {
        siteId: SITE,
        storagePrefix: snapshotPrefix(SITE, "a"),
        parent: null,
        files: tree({ "../escape.html": "x" })
      })
    ).rejects.toThrow(/Unsafe/);
    const hash = hashBytes(encoder.encode("x"));
    const forged = JSON.stringify({
      version: 1,
      blobs: blobPrefix(SITE),
      files: { "a/../b.html": { hash, size: 1 } }
    });
    expect(parseSourceManifest(encoder.encode(forged))).toBeNull();
    expect(
      parseSourceManifest(
        encoder.encode(
          JSON.stringify({
            version: 1,
            blobs: blobPrefix(SITE),
            files: { "ok.html": { hash: "short", size: 1 } }
          })
        )
      )
    ).toBeNull();
  });

  it("bounds how many bodies are read at once", async () => {
    const inner = new MemoryBlobStore();
    const store = new CountingBlobStore(inner);
    const files = new Map<string, Uint8Array>();
    for (let index = 0; index < 40; index += 1) {
      files.set(`p/${index}.html`, encoder.encode(`page ${index}`));
    }
    await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: snapshotPrefix(SITE, "a"),
      parent: null,
      files
    });
    expect(store.peakInflight).toBeLessThanOrEqual(8);
    store.reset();
    let seen = 0;
    await forEachSourceFile(store, snapshotPrefix(SITE, "a"), () => {
      seen += 1;
    });
    expect(seen).toBe(40);
    expect(store.peakInflight).toBeLessThanOrEqual(8);
    expect(store.counts.get).toBe(41);
  });

  it("commits a delta without reading the rest of the tree", async () => {
    const inner = new MemoryBlobStore();
    const store = new CountingBlobStore(inner);
    const base = await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: snapshotPrefix(SITE, "a"),
      parent: null,
      files: tree({ "index.html": "one", "a.html": "a", "b.html": "b", "gone.html": "x" }),
      meta: { analytics: "on" }
    });
    store.reset();
    const next = await commitSourceDelta(store, {
      siteId: SITE,
      storagePrefix: snapshotPrefix(SITE, "b"),
      parent: base.manifest,
      upserts: tree({ "a.html": "a2", "new.html": "n", "b.html": "b" }),
      removals: ["gone.html"]
    });
    expect(Object.keys(next.manifest.files)).toEqual([
      "a.html",
      "b.html",
      "index.html",
      "new.html"
    ]);
    expect(next.uploaded).toBe(2);
    expect(store.counts.put).toBe(3);
    expect(store.counts.get + store.counts.list + store.counts.copy).toBe(0);
    expect(next.manifest.meta).toEqual({ analytics: "on" });
    expect(next.fileCount).toBe(4);
    expect(texts(await readSourceFiles(inner, snapshotPrefix(SITE, "b")))).toEqual({
      "a.html": "a2",
      "b.html": "b",
      "index.html": "one",
      "new.html": "n"
    });
    expect((await readSourceFiles(inner, snapshotPrefix(SITE, "a"))).size).toBe(4);
    const replaced = await commitSourceDelta(store, {
      siteId: SITE,
      storagePrefix: snapshotPrefix(SITE, "c"),
      parent: next.manifest,
      upserts: new Map(),
      meta: { analytics: "off" }
    });
    expect(replaced.manifest.meta).toEqual({ analytics: "off" });
    expect(replaced.uploaded).toBe(0);
  });

  it("reads only the paths asked for", async () => {
    const inner = new MemoryBlobStore();
    const store = new CountingBlobStore(inner);
    const prefix = snapshotPrefix(SITE, "a");
    await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: null,
      files: tree({ "a.html": "a", "b.html": "b", ".flagstage/skills/site/SKILL.md": "skill" })
    });
    store.reset();
    const files = await readSourceFiles(store, prefix, (path) =>
      path.startsWith(".flagstage/skills/")
    );
    expect([...files.keys()]).toEqual([".flagstage/skills/site/SKILL.md"]);
    expect(store.counts.get).toBe(2);
  });

  it("writes a manifest for a snapshot stored as a src/ tree, once", async () => {
    const inner = new MemoryBlobStore();
    const store = new CountingBlobStore(inner);
    const legacy = snapshotPrefix(SITE, "legacy");
    await inner.put(`${sourcePrefix(legacy)}index.html`, encoder.encode("home"));
    await inner.put(`${sourcePrefix(legacy)}a.html`, encoder.encode("home"));
    await inner.put(`${sourcePrefix(legacy)}b.html`, encoder.encode("b"));
    const first = await loadSourceManifest(store, { siteId: SITE, storagePrefix: legacy });
    expect(Object.keys(first.files)).toEqual(["a.html", "b.html", "index.html"]);
    expect(store.counts.put).toBe(1);
    expect(store.copies.filter((key) => key.startsWith(blobPrefix(SITE)))).toHaveLength(2);
    store.reset();
    const again = await loadSourceManifest(store, { siteId: SITE, storagePrefix: legacy });
    expect(again).toEqual(first);
    expect(store.counts.get).toBe(1);
    expect(store.counts.put).toBe(0);
    expect(decoder.decode((await inner.get(`${sourcePrefix(legacy)}index.html`))?.body)).toBe(
      "home"
    );
    expect(texts(await readSourceFiles(inner, legacy))).toEqual({
      "a.html": "home",
      "b.html": "b",
      "index.html": "home"
    });
  });
});

it("rejects a changed staged object before copying it into the shared pool", async () => {
  const store = new MemoryBlobStore();
  await store.put("capture/movie", Buffer.from("bad"));
  await expect(
    commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: "draft/",
      files: new Map(),
      parent: null,
      references: new Map([
        ["movie", { key: "capture/movie", hash: hashBytes(Buffer.from("old")), size: 3 }]
      ])
    })
  ).rejects.toThrow(/hash/);
  expect(await store.list(blobPrefix(SITE))).toEqual([]);
  expect(await readSourceManifest(store, "draft/")).toBeNull();
});
