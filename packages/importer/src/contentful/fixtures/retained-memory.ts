import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { MemoryBlobStore } from "@flagstage/storage";
import { createContentfulImporter, collectionPath } from "../importer";
import { STATE_PATH, STORE_PATH } from "../state";
import type { PreviousSource } from "../../interface";

// Keep the mock storage footprint small without hiding retained buffers in
// the importer. Generate the next API page only when the client asks for it.
class CompressedStore extends MemoryBlobStore {
  override async put(key: string, bytes: Uint8Array, type?: string) {
    await super.put(key, new Uint8Array(gzipSync(bytes, { level: 1 })), type);
  }
  override async get(key: string) {
    const object = await super.get(key);
    return object && { ...object, body: gunzipSync(object.body) };
  }
}

function retained() {
  global.gc!();
  global.gc!();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
}

async function measure(count: number) {
  const store = new CompressedStore();
  const peaks: number[] = [];
  let peak = 0;
  let previous: PreviousSource | undefined;
  const importer = createContentfulImporter({
    sleep: async () => {},
    fetch: async (url) => {
      const { pathname, searchParams: q } = new URL(url);
      if (pathname.endsWith("/locales"))
        return Response.json({ items: [{ code: "en", default: true }] });
      if (pathname.endsWith("/content_types"))
        return Response.json({
          items: [
            {
              sys: { id: "note", type: "ContentType" },
              name: "Note",
              fields: [{ id: "title", type: "Symbol", name: "Title" }]
            }
          ]
        });
      const query = pathname.endsWith("/entries");
      const token = q.get("sync_token");
      if (previous) assert.equal(token, "delta");
      const assets = q.get("type") === "Asset" || token?.startsWith("asset-");
      const start = Number(q.get("skip") ?? token?.replace("asset-", "") ?? 0);
      if (!query && (token === "delta" || q.get("type") === "Deletion"))
        return Response.json({ items: [], nextSyncUrl: "/sync?sync_token=delta" });
      const total = assets ? count / 5 : count;
      const end = Math.min(total, start + 100);
      if (end === total) peak = Math.max(peak, retained());
      const items = Array.from({ length: end - start }, (_, index) => {
        const id = String(start + index).padStart(6, "0");
        if (assets)
          return {
            sys: { type: "Asset", id },
            fields: { description: { en: id + "y".repeat(10240) } }
          };
        return {
          sys: { type: "Entry", id, contentType: { sys: { id: "note" } } },
          fields: {
            title: { en: id },
            body: { en: id + "x".repeat(10240) },
            ...(!query && start + index < count / 5
              ? { picture: { en: { sys: { type: "Link", linkType: "Asset", id } } } }
              : {})
          }
        };
      });
      return Response.json({
        items,
        total,
        skip: start,
        nextPageUrl: end < total ? "/sync?sync_token=" + (assets ? "asset-" : "") + end : undefined,
        nextSyncUrl: "/sync?sync_token=delta"
      });
    }
  });
  for (const mode of ["sync", "sync", "query"]) {
    if (mode === "query") previous = undefined;
    peak = 0;
    const base = retained();
    const result = await importer.run({
      store,
      previous,
      siteId: "test",
      sourceUrl: "https://example.org",
      appOrigin: "https://app.example.org",
      caps: { maxAssets: 0, maxPages: count, maxDepth: 1 },
      secrets: { accessToken: "test" },
      config: {
        spaceId: "test",
        mode,
        pagination: "skip",
        templateSamples: 0,
        contentTypes: { note: { role: "data" } }
      },
      fetchPage: async () => null,
      onProgress: ({ stage }) => {
        if (stage === "crawling" || stage === "rewriting") peak = Math.max(peak, retained());
      }
    });
    peaks.push(peak - base);
    assert.equal(
      [...store.objects.keys()].some((key) => key.includes("/records/")),
      false
    );
    const collection = result.pages.find((file) => file.path === collectionPath("note"))!;
    const bytes = collection.stored
      ? (await store.get(collection.stored.key))!.body
      : collection.body;
    assert.equal(JSON.parse(Buffer.from(bytes).toString()).items.length, count);
    const state = result.pages.find((file) => file.path === STATE_PATH)!.body;
    const sync = result.pages.find((file) => file.path === STORE_PATH);
    previous = Object.assign(async (path: string) => (path === STATE_PATH ? state : null), {
      ref: async (path: string) =>
        path === STORE_PATH && sync?.stored
          ? { path, ...sync.stored, contentType: sync.contentType }
          : undefined
    });
  }
  return peaks;
}

console.log(JSON.stringify([await measure(1000), await measure(10000)]));
