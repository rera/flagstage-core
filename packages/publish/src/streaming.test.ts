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
    for (let i = 0; i < 48; i++) {
      const hash = i.toString(16).padStart(64, "0");
      const key = blobKey(blobPrefix(siteId), hash);
      // The body is represented by a sentinel. It must never be fetched.
      await store.put(key, Buffer.from(String(i)));
      references.set("media/" + i + ".mp4", { hash, key, size: 64 * 1024 * 1024 });
    }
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
    expect(await get(key)).toMatchObject({ contentType: "video/mp4", body: Buffer.from("47") });
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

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
