import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  MemoryBlobStore,
  commitSourceTree,
  blobKey,
  blobPrefix,
  livePrefix,
  readOutputFile,
  hashBytes,
  readOutputManifest
} from "@flagstage/storage";
import { materializeOutput, reviewStoredPublish } from "./materialize";
import { syncLive } from "./live";

it("publishes, reviews and restores a 3 GiB site by reference without local files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "snapshot-test-"));
  vi.stubEnv("TMPDIR", dir);
  try {
    const store = new MemoryBlobStore();
    const siteId = "demo";
    const references = new Map();
    const chunk = Buffer.alloc(1024 ** 2, 42);
    const digest = createHash("sha256");
    for (let i = 0; i < 64; i++) digest.update(chunk);
    const hash = digest.digest("hex");
    const mediaKey = blobKey(blobPrefix(siteId), hash);
    // Simulate an object store with one shared backing object for all aliases.
    await store.put(mediaKey, chunk);
    for (let i = 0; i < 48; i++)
      references.set("media/" + i + ".mp4", { hash, key: mediaKey, size: 64 * chunk.length });
    const stream = store.getStream.bind(store);
    vi.spyOn(store, "getStream").mockImplementation(async (key) =>
      key !== mediaKey
        ? stream(key)
        : {
            size: 64 * chunk.length,
            contentType: "video/mp4",
            body: (async function* () {
              for (let i = 0; i < 64; i++) {
                expect(readdirSync(dir)).toEqual([]);
                yield chunk;
              }
            })()
          }
    );
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation(async (key) => {
      expect(readdirSync(dir)).toEqual([]);
      if ([...references.values()].some((ref) => ref.key === key))
        throw new Error("unexpected media read");
      return get(key);
    });
    for (const storagePrefix of ["first/", "second/"]) {
      await commitSourceTree(store, {
        storagePrefix,
        siteId,
        parent: null,
        files: new Map([["index.html", Buffer.from(storagePrefix)]]),
        references: storagePrefix === "first/" ? references : undefined
      });
      await materializeOutput({ store, siteId, storagePrefix });
      await reviewStoredPublish({ store, storagePrefix, mode: "import" });
      await syncLive(store, { siteId, storagePrefix });
    }
    const key = livePrefix(siteId) + "media/47.mp4";
    expect(await get(key)).toBeNull();
    await syncLive(store, { siteId, storagePrefix: "first/" });
    expect(await get(key)).toMatchObject({ contentType: "video/mp4", body: chunk });
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

it("does not expose a partial output when a page fails to build", async () => {
  const store = new MemoryBlobStore();
  const input = { siteId: "demo", storagePrefix: "draft/" };
  await commitSourceTree(store, {
    ...input,
    parent: null,
    files: new Map([
      ["a.html", Buffer.from("one")],
      ["b.html", Buffer.from('<!--#include virtual="/_inc/missing.html" -->')]
    ])
  });
  await expect(materializeOutput({ ...input, store })).rejects.toThrow(/include/i);
  expect(await readOutputManifest(store, input.storagePrefix)).toBeNull();
});

it.each(["missing", "corrupt"])(
  "rejects %s media before writing an output manifest",
  async (failure) => {
    const store = new MemoryBlobStore();
    const input = { siteId: "demo", storagePrefix: "draft/" };
    const bytes = Buffer.from("abc");
    await commitSourceTree(store, {
      ...input,
      parent: null,
      files: new Map([["video.mp4", bytes]])
    });
    const key = blobKey(blobPrefix(input.siteId), hashBytes(bytes));
    if (failure === "missing") await store.delete(key);
    else await store.put(key, Buffer.from("bad"));
    await expect(materializeOutput({ ...input, store })).rejects.toThrow(/missing|hash/);
    expect(await readOutputManifest(store, input.storagePrefix)).toBeNull();
  }
);

it("stitches split includes in large extensionless files and tracks fragment changes", async () => {
  const store = new MemoryBlobStore();
  const siteId = "demo";
  const path = "notice";
  const body = Buffer.from("a".repeat(5 * 1024 ** 2) + '<!--#include virtual="/_inc/message" -->!');
  const key = blobKey(blobPrefix(siteId), hashBytes(body));
  const getStream = store.getStream.bind(store);
  vi.spyOn(store, "getStream").mockImplementation(async (k) =>
    k !== key
      ? getStream(k)
      : {
          size: body.length,
          contentType: "text/plain",
          body: (async function* () {
            yield body.subarray(0, 5 * 1024 ** 2 + 4);
            yield body.subarray(5 * 1024 ** 2 + 4, -2);
            yield body.subarray(-2);
          })()
        }
  );
  let previousStoragePrefix;
  for (const storagePrefix of ["one/", "two/"]) {
    await commitSourceTree(store, {
      siteId,
      storagePrefix,
      parent: null,
      files: new Map([
        [path, body],
        ["_inc/message", Buffer.from(storagePrefix)]
      ])
    });
    const result = await materializeOutput({ store, siteId, storagePrefix, previousStoragePrefix });
    expect(result.incremental).toBe(!!previousStoragePrefix);
    const manifest = await readOutputManifest(store, storagePrefix);
    if (!manifest) throw new Error("missing manifest");
    const output = await readOutputFile(store, storagePrefix, manifest, path);
    expect(Buffer.from(output!.body).subarray(-5).toString()).toBe(storagePrefix + "!");
    expect(await store.list(blobPrefix(siteId) + "staging/")).toEqual([]);
    previousStoragePrefix = storagePrefix;
  }
});

it("cleans up a streamed include when its fragment cannot be resolved", async () => {
  const store = new MemoryBlobStore();
  const input = { siteId: "demo", storagePrefix: "draft/" };
  await commitSourceTree(store, {
    ...input,
    parent: null,
    files: new Map([["notice.md", Buffer.from('text<!--#include virtual="/_inc/missing" -->')]])
  });
  await expect(materializeOutput({ ...input, store })).rejects.toThrow(/missing include/i);
  expect(await store.list(blobPrefix(input.siteId) + "staging/")).toEqual([]);
  expect(await readOutputManifest(store, input.storagePrefix)).toBeNull();
});
