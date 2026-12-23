import { afterEach, describe, expect, it, vi } from "vitest";

import { PLUGINS_PATH } from "@flagstage/plugins";
import {
  CountingBlobStore,
  MemoryBlobStore,
  buildIndexKey,
  commitSourceTree,
  outputObjectKey,
  readOutputManifest,
  readSourceFiles,
  readSourceManifest,
  snapshotPrefix,
  sourceManifestKey,
  sourcePrefix
} from "@flagstage/storage";

import { ensureFinishedOutput, materializeOutput } from "./materialize";

const SITE = "site-finished-output";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

let serviceUp = false;
const requests: string[] = [];

function mockNetwork() {
  requests.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubEnv("FLAGSTAGE_OEMBED_API_BASE", "");
  vi.stubEnv("FLAGSTAGE_ALLOW_PRIVATE_FETCH", "1");
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    if (!serviceUp || !url.includes("youtube.com/oembed")) {
      return new Response("unavailable", { status: 503 });
    }
    return new Response(
      JSON.stringify({
        type: "video",
        title: "Venue tour",
        provider_name: "YouTube",
        width: 480,
        height: 270,
        html: '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>'
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function snapshot(store: CountingBlobStore, id: string) {
  const prefix = snapshotPrefix(SITE, id);
  const files = {
    [PLUGINS_PATH]: JSON.stringify({ version: 1, plugins: { embeds: { enabled: true } } }),
    "index.html": `<!doctype html><html><head><title>Home</title></head><body><main><!--#embed url="${VIDEO}" --></main></body></html>`
  };
  await commitSourceTree(store, {
    siteId: SITE,
    storagePrefix: prefix,
    parent: null,
    files: new Map(Object.entries(files).map(([path, body]) => [path, encoder.encode(body)]))
  });
  await materializeOutput({ store, siteId: SITE, storagePrefix: prefix });
  return prefix;
}

async function home(store: CountingBlobStore, prefix: string): Promise<string> {
  const manifest = await readOutputManifest(store, prefix);
  if (!manifest) throw new Error("No output manifest.");
  const object = await store.get(outputObjectKey(prefix, manifest, "index.html"));
  return decoder.decode(object?.body);
}

/** The pages the build index says still hold an embed link, or undefined when it records none. */
async function recordedPages(store: CountingBlobStore, prefix: string) {
  const object = await store.get(buildIndexKey(prefix));
  return (JSON.parse(decoder.decode(object?.body)) as { embedPages?: Record<string, string[]> })
    .embedPages;
}

it("downloads the source from the first manifest read during a full build", async () => {
  const store = new CountingBlobStore(new MemoryBlobStore());
  const storagePrefix = snapshotPrefix(SITE, "changing");
  const key = sourceManifestKey(storagePrefix);
  const commit = (html: string) =>
    commitSourceTree(store, {
      siteId: SITE,
      storagePrefix,
      parent: null,
      files: new Map([["index.html", encoder.encode(html)]])
    });
  await commit("<p>Original</p>");
  const original = await store.get(key);
  await commit("<p>Replacement</p>");

  const get = store.get.bind(store);
  let reads = 0;
  vi.spyOn(store, "get").mockImplementation(async (path) => {
    if (path === key && ++reads === 1) return original;
    return get(path);
  });

  await materializeOutput({ store, siteId: SITE, storagePrefix });
  expect(await home(store, storagePrefix)).toContain("Original");
  expect(reads).toBe(1);
});

describe("ensureFinishedOutput", () => {
  it("rebuilds existing output when the snapshot has no source manifest", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const storagePrefix = snapshotPrefix(SITE, "legacy");
    const input = { store, siteId: SITE, storagePrefix };
    const key = sourcePrefix(storagePrefix) + "index.html";
    await store.put(key, encoder.encode("<p>Before</p>"));
    await materializeOutput(input);
    expect(await home(store, storagePrefix)).toContain("Before");
    expect(await readSourceManifest(store, storagePrefix)).toBeNull();

    await store.put(key, encoder.encode("<p>After</p>"));
    await ensureFinishedOutput(input);
    expect(await home(store, storagePrefix)).toContain("After");
  });

  it("keeps a build that resolved every embed, and reads nothing but its three records", async () => {
    mockNetwork();
    serviceUp = true;
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = await snapshot(store, "resolved");
    expect(await recordedPages(store, prefix)).toEqual({});

    store.reset();
    requests.length = 0;
    await ensureFinishedOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(requests).toEqual([]);
    expect(store.counts.put).toBe(0);
    expect(store.counts.get).toBeLessThanOrEqual(3);
  });

  it("builds again when the build left an embed as a link, and asks the service once more", async () => {
    mockNetwork();
    serviceUp = false;
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = await snapshot(store, "down");
    expect(await recordedPages(store, prefix)).toEqual({ "index.html": [VIDEO] });
    expect(await home(store, prefix)).toContain('data-embed="link"');

    serviceUp = true;
    await ensureFinishedOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(await home(store, prefix)).toContain('data-embed="facade"');
    expect(await recordedPages(store, prefix)).toEqual({});
  });

  it("builds again when the build index has no count, as it did before counts were recorded", async () => {
    mockNetwork();
    serviceUp = true;
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = await snapshot(store, "uncounted");
    const object = await store.get(buildIndexKey(prefix));
    const stored = JSON.parse(decoder.decode(object?.body)) as Record<string, unknown>;
    delete stored.embedPages;
    await store.put(buildIndexKey(prefix), encoder.encode(JSON.stringify(stored)));

    store.reset();
    await ensureFinishedOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(store.counts.get).toBeGreaterThan(3);
    expect(await recordedPages(store, prefix)).toEqual({});
  });

  it("builds again when the source changed after the build, even though no embed is left", async () => {
    mockNetwork();
    serviceUp = true;
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = await snapshot(store, "stale");
    expect(await recordedPages(store, prefix)).toEqual({});
    expect(await home(store, prefix)).toContain("Home");

    const files = await readSourceFiles(store, prefix);
    files.set(
      "index.html",
      encoder.encode("<!doctype html><html><body><main>Edited</main></body></html>")
    );
    await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: await readSourceManifest(store, prefix),
      files
    });
    expect(await home(store, prefix)).not.toContain("Edited");

    await ensureFinishedOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(await home(store, prefix)).toContain("Edited");
  });

  it("builds a snapshot that has no output", async () => {
    mockNetwork();
    serviceUp = true;
    const store = new CountingBlobStore(new MemoryBlobStore());
    const prefix = snapshotPrefix(SITE, "unbuilt");
    await commitSourceTree(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: null,
      files: new Map([["index.html", encoder.encode("<p>Hi</p>")]])
    });
    const built = await ensureFinishedOutput({ store, siteId: SITE, storagePrefix: prefix });
    expect(Object.keys(built.files)).toContain("index.html");
  });
});
