import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { MemoryBlobStore, commitSourceTree, openSource } from "@flagstage/storage";
import { deleteCapture } from "./capture";
import { MediaDownloads } from "./media";
import { publicFetch } from "./public-fetch";

const MiB = 1024 * 1024;
const url = "https://media.example.com/file.mp4";
const prefix = "imports/run/media/";
function fixture(limit: number) {
  const store = new MemoryBlobStore();
  const chunk = Buffer.alloc(MiB, 42);
  let pulls = 0;
  const cancel = vi.fn();
  const fetchPage = publicFetch({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (pulls === 8) controller.close();
            else {
              pulls++;
              controller.enqueue(chunk);
            }
          },
          cancel
        }),
        { headers: { "content-type": "video/mp4" } }
      )
  });
  const media = new MediaDownloads({
    fetchPage,
    destination: { store, prefix },
    maxAssets: 2,
    maxMediaBytes: limit
  });
  return { store, media, cancel, pulls: () => pulls };
}
it("streams guarded downloads before EOF and commits their hashes by copy", async () => {
  const { store, media, pulls } = fixture(10 * MiB);
  const write = store.putStream.bind(store);
  let startedAt = -1;
  vi.spyOn(store, "putStream").mockImplementation(async (...args) => {
    startedAt = pulls();
    await write(...args);
  });
  const result = await media.request(url);
  await media.close();
  if (!result.ok || !result.file.stored) throw new Error("Missing media");
  expect(startedAt).toBeLessThan(8);
  expect(result.file.body.length).toBe(0);
  const { stored, path } = result.file;
  const expected = createHash("sha256")
    .update(Buffer.alloc(8 * MiB, 42))
    .digest("hex");
  expect(stored).toMatchObject({ hash: expected, size: 8 * MiB });
  const storagePrefix = "draft/";
  const copy = vi.spyOn(store, "copy");
  await commitSourceTree(store, {
    storagePrefix,
    siteId: "demo",
    parent: null,
    files: new Map(),
    references: new Map([[path, stored]])
  });
  expect(copy).toHaveBeenCalledOnce();
  await deleteCapture(store, prefix);
  expect(await store.list(prefix)).toEqual([]);
  const snapshot = await openSource(store, storagePrefix);
  expect((await snapshot.get(path))?.body.byteLength).toBe(8 * MiB);
});

it("cancels chunked responses at the media limit without leaving a staged object", async () => {
  const { store, media, cancel, pulls } = fixture(2 * MiB);
  expect(await media.request(url)).toMatchObject({
    ok: false,
    reason: expect.stringContaining("2 MB")
  });
  await media.close();
  expect(cancel).toHaveBeenCalledOnce();
  expect(pulls()).toBeLessThan(8);
  expect(await store.list(prefix)).toEqual([]);
});
