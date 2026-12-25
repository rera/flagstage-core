import { cssParts, scanCss } from "./css-stream";
import { mediaRefsIn } from "./media-refs";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { MemoryBlobStore, commitSourceTree, openSource } from "@flagstage/storage";
import { captureFileKey, hydrateCaptured, deleteCapture } from "./capture";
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

it("resumes with editable stylesheets and references to stored media", async () => {
  const store = new MemoryBlobStore();
  await store.put(captureFileKey(prefix, "site.css"), Buffer.from("body{}"), "text/css");
  await store.put(captureFileKey(prefix, "movie.mp4"), Buffer.alloc(6 * MiB), "video/mp4");
  const result = await hydrateCaptured(store, {
    pages: [],
    assets: ["site.css", "movie.mp4"].map((path) => ({
      path,
      body: new Uint8Array(),
      contentType: ""
    })),
    capturePrefix: prefix,
    forms: [],
    redirects: [],
    stats: { pages: 0, assets: 2 },
    report: { forms: [], plugins: [], cssBackgrounds: [], missingAssets: [], uncertain: [] }
  });
  expect(result.assets[0]?.body).toEqual(Buffer.from("body{}"));
  expect(result.assets[1]?.body.length).toBe(0);
  expect(result.assets[1]?.stored?.size).toBe(6 * MiB);
});

it("bounds the combined retained page and stylesheet bytes during resume", async () => {
  const store = new MemoryBlobStore();
  const chunk = Buffer.alloc(2 * MiB, 65);
  const files = Array.from({ length: 32 }, (_, i) => ({
    path: i + (i < 16 ? ".html" : ".css"),
    body: new Uint8Array(),
    contentType: "text/plain"
  }));
  for (const file of files) await store.put(captureFileKey(prefix, file.path), chunk);
  const result = await hydrateCaptured(store, {
    capturePrefix: prefix,
    pages: files.slice(0, 16),
    assets: files.slice(16),
    forms: [],
    redirects: [],
    stats: { pages: 16, assets: 16 },
    report: { forms: [], plugins: [], cssBackgrounds: [], missingAssets: [], uncertain: [] }
  });
  const all = [...result.pages, ...result.assets];
  expect(all.reduce((sum, file) => sum + file.body.length, 0)).toBeLessThanOrEqual(24 * MiB);
  expect(all.reduce((sum, file) => sum + (file.stored?.size ?? file.body.length), 0)).toBe(
    64 * MiB
  );
});

it("keeps split CSS media expressions intact with bounded reads", async () => {
  const address = "https://media.example.org/a.png";
  const css =
    " ".repeat(65534) +
    'image-set("' +
    address +
    '" 1x, url(' +
    address +
    ") 2x)" +
    " ".repeat(2 * MiB) +
    "@import url(https://media.example.org/style.css);";
  const bytes = Buffer.from(css);
  async function* chunks() {
    for (let i = 0; i < bytes.length; i += 4093) yield bytes.subarray(i, i + 4093);
  }
  const found: string[] = [];
  for await (const part of cssParts(chunks())) {
    expect(part.length).toBeLessThanOrEqual(132 * 1024);
    found.push(...mediaRefsIn(part, "css"));
  }
  expect(found).toEqual(mediaRefsIn(css, "css"));
});

it("leaves non-UTF-8 stylesheets alone and propagates storage failures", async () => {
  async function* bytes(broken: boolean) {
    yield Buffer.from("body{}");
    if (broken) throw new Error("Read interrupted");
    yield Buffer.from([255]);
  }
  expect(await scanCss(cssParts(bytes(false)), vi.fn())).toBe(false);
  await expect(scanCss(cssParts(bytes(true)), vi.fn())).rejects.toThrow("Read interrupted");
});
