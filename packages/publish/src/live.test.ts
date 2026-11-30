import { describe, expect, it } from "vitest";

import {
  CountingBlobStore,
  MemoryBlobStore,
  commitSourceTree,
  livePendingKey,
  livePrefix,
  liveStateKey,
  manifestKey,
  outputPrefix,
  type BlobStore
} from "@flagstage/storage";

import { readLiveState, syncLive } from "./live";
import { materializeOutput } from "./materialize";

const TAG = '<script src="/_flagstage/alerts.js" defer></script>\n';
const page = (html: string) => `${html}\n${TAG}`;
const SCRIPT = "_flagstage/alerts.js";

const text = new TextEncoder();
const decode = new TextDecoder();
const SITE = "site";
const LIVE = livePrefix(SITE);

async function snapshotOf(
  store: BlobStore,
  id: string,
  files: Record<string, string>
): Promise<string> {
  const storagePrefix = `snapshots/${SITE}/${id}/`;
  await commitSourceTree(store, {
    siteId: SITE,
    storagePrefix,
    parent: null,
    files: new Map(Object.entries(files).map(([path, body]) => [path, text.encode(body)]))
  });
  await materializeOutput({ store, siteId: SITE, storagePrefix });
  return storagePrefix;
}

async function liveText(store: BlobStore, key: string): Promise<string | null> {
  const object = await store.get(`${LIVE}${key}`);
  return object ? decode.decode(object.body) : null;
}

async function liveKeys(store: BlobStore): Promise<string[]> {
  return (await store.list(LIVE)).map((item) => item.key.slice(LIVE.length)).sort();
}

function site(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "index.html": "<p>Home</p>",
    "about/index.html": "<p>About</p>",
    "assets/a.css": "body{}",
    ...extra
  };
}

describe("live tree", () => {
  it("writes every file the first time, at one prefix, with the content type of its path", async () => {
    const store = new MemoryBlobStore();
    const first = await snapshotOf(store, "a", site());
    const synced = await syncLive(store, { siteId: SITE, storagePrefix: first });
    expect(synced.publicPrefix).toBe(LIVE);
    expect(synced.first).toBe(true);
    expect(synced.populated).toBe(false);
    expect(await liveKeys(store)).toEqual([
      SCRIPT,
      "about/index.html",
      "assets/a.css",
      "index.html"
    ]);
    expect(await liveText(store, "index.html")).toBe(page("<p>Home</p>"));
    expect((await store.get(`${LIVE}assets/a.css`))?.contentType).toBe("text/css; charset=utf-8");
    expect((await store.get(`${LIVE}index.html`))?.contentType).toBe("text/html; charset=utf-8");
    const state = await readLiveState(store, SITE);
    expect(state?.snapshotPrefix).toBe(first);
    expect(await store.get(livePendingKey(SITE))).toBeNull();
  });

  it("keeps the state and the journal outside the served prefix", () => {
    expect(liveStateKey(SITE).startsWith(LIVE)).toBe(false);
    expect(livePendingKey(SITE).startsWith(LIVE)).toBe(false);
  });

  it("writes only the file that changed, and leaves every other object alone", async () => {
    const base = new MemoryBlobStore();
    const store = new CountingBlobStore(base);
    const first = await snapshotOf(store, "a", site());
    await syncLive(store, { siteId: SITE, storagePrefix: first });
    const second = await snapshotOf(store, "b", site({ "about/index.html": "<p>About v2</p>" }));
    store.reset();
    const synced = await syncLive(store, { siteId: SITE, storagePrefix: second });
    expect(synced.changed).toEqual(["about/index.html"]);
    expect(synced.removed).toEqual([]);
    expect(synced.first).toBe(false);
    expect(store.copies).toEqual([`${LIVE}about/index.html`]);
    expect(store.counts.copy).toBe(1);
    expect(store.counts.delete).toBe(1);
    expect(store.deletes).toEqual([livePendingKey(SITE)]);
    expect(store.counts.list).toBe(0);
    expect(await liveText(store, "about/index.html")).toBe(page("<p>About v2</p>"));
    expect(await liveText(store, "index.html")).toBe(page("<p>Home</p>"));
  });

  it("makes no writes when the target is what is already live", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const first = await snapshotOf(store, "a", site());
    await syncLive(store, { siteId: SITE, storagePrefix: first });
    store.reset();
    const again = await syncLive(store, { siteId: SITE, storagePrefix: first });
    expect(again.changed).toEqual([]);
    expect(again.removed).toEqual([]);
    expect(store.counts.put + store.counts.copy + store.counts.delete).toBe(0);
  });

  it("deletes a page that left the site and writes assets before pages", async () => {
    const base = new MemoryBlobStore();
    const store = new CountingBlobStore(base);
    const first = await snapshotOf(store, "a", site());
    await syncLive(store, { siteId: SITE, storagePrefix: first });
    const second = await snapshotOf(store, "b", {
      "index.html": '<p>Home <a href="/news/">News</a></p>',
      "assets/a.css": "body{}",
      "assets/b.css": "p{}",
      "news/index.html": "<p>News</p>"
    });
    store.reset();
    const synced = await syncLive(store, { siteId: SITE, storagePrefix: second });
    expect(synced.removed).toEqual(["about/index.html"]);
    expect(await liveText(store, "about/index.html")).toBeNull();
    const order = store.copies.map((key) => key.slice(LIVE.length));
    expect(order.indexOf("assets/b.css")).toBeLessThan(order.indexOf("news/index.html"));
    expect(order.indexOf("assets/b.css")).toBeLessThan(order.indexOf("index.html"));
  });

  it("rolls back to an older snapshot by writing the difference", async () => {
    const base = new MemoryBlobStore();
    const store = new CountingBlobStore(base);
    const first = await snapshotOf(store, "a", site());
    const second = await snapshotOf(
      store,
      "b",
      site({ "about/index.html": "<p>About v2</p>", "news/index.html": "<p>News</p>" })
    );
    await syncLive(store, { siteId: SITE, storagePrefix: first });
    await syncLive(store, { siteId: SITE, storagePrefix: second });
    expect(await liveText(store, "news/index.html")).toBe(page("<p>News</p>"));
    store.reset();
    const back = await syncLive(store, { siteId: SITE, storagePrefix: first });
    expect(back.changed).toEqual(["about/index.html"]);
    expect(back.removed).toEqual(["news/index.html"]);
    expect(store.counts.copy).toBe(1);
    expect(await liveText(store, "about/index.html")).toBe(page("<p>About</p>"));
    expect(await liveText(store, "news/index.html")).toBeNull();
    expect((await readLiveState(store, SITE))?.snapshotPrefix).toBe(first);
  });

  it("finishes an interrupted sync on the next call", async () => {
    const base = new MemoryBlobStore();
    const first = await snapshotOf(base, "a", site());
    await syncLive(base, { siteId: SITE, storagePrefix: first });
    const second = await snapshotOf(
      base,
      "b",
      site({ "about/index.html": "<p>About v2</p>", "news/index.html": "<p>News</p>" })
    );
    let copies = 0;
    const flaky: BlobStore = {
      put: (key, body, type) => base.put(key, body, type),
      get: (key) => base.get(key),
      list: (prefix) => base.list(prefix),
      delete: (key) => base.delete(key),
      copy: async (from, to, options) => {
        copies += 1;
        if (copies === 2) throw new Error("connection reset");
        await base.copy(from, to, options);
      }
    };
    await expect(syncLive(flaky, { siteId: SITE, storagePrefix: second })).rejects.toThrow(
      /connection reset/
    );
    expect((await readLiveState(base, SITE))?.snapshotPrefix).toBe(first);
    expect(await base.get(livePendingKey(SITE))).toBeTruthy();
    const resumed = await syncLive(base, { siteId: SITE, storagePrefix: second });
    expect(resumed.changed.sort()).toEqual(["about/index.html", "news/index.html"]);
    expect(await liveText(base, "about/index.html")).toBe(page("<p>About v2</p>"));
    expect(await liveText(base, "news/index.html")).toBe(page("<p>News</p>"));
    expect(await base.get(livePendingKey(SITE))).toBeNull();
  });

  it("does not leave a page behind when a sync was interrupted and the site then rolled back", async () => {
    const base = new MemoryBlobStore();
    const first = await snapshotOf(base, "a", site());
    await syncLive(base, { siteId: SITE, storagePrefix: first });
    const second = await snapshotOf(base, "b", site({ "news/index.html": "<p>News</p>" }));
    const failing: BlobStore = {
      put: (key, body, type) => base.put(key, body, type),
      get: (key) => base.get(key),
      list: (prefix) => base.list(prefix),
      delete: (key) => base.delete(key),
      copy: async (from, to, options) => {
        await base.copy(from, to, options);
        if (to.endsWith("news/index.html")) throw new Error("timed out");
      }
    };
    await expect(syncLive(failing, { siteId: SITE, storagePrefix: second })).rejects.toThrow(
      /timed out/
    );
    expect(await liveText(base, "news/index.html")).toBe(page("<p>News</p>"));
    const back = await syncLive(base, { siteId: SITE, storagePrefix: first });
    expect(back.removed).toEqual(["news/index.html"]);
    expect(await liveText(base, "news/index.html")).toBeNull();
    expect(await liveKeys(base)).toEqual([
      SCRIPT,
      "about/index.html",
      "assets/a.css",
      "index.html"
    ]);
  });

  it("keeps the journal when invalidation fails, so a retry invalidates the change again", async () => {
    const store = new MemoryBlobStore();
    const first = await snapshotOf(store, "a", site());
    await syncLive(store, { siteId: SITE, storagePrefix: first });
    const second = await snapshotOf(store, "b", site({ "assets/a.css": "body{color:red}" }));
    await expect(
      syncLive(store, { siteId: SITE, storagePrefix: second }, async () => {
        throw new Error("CloudFront 503");
      })
    ).rejects.toThrow(/503/);
    expect(await liveText(store, "assets/a.css")).toBe("body{color:red}");
    const invalidated: string[][] = [];
    const retry = await syncLive(store, { siteId: SITE, storagePrefix: second }, async (sync) => {
      invalidated.push([...sync.changed, ...sync.removed]);
    });
    expect(retry.changed).toEqual(["assets/a.css"]);
    expect(invalidated).toEqual([["assets/a.css"]]);
    expect(await store.get(livePendingKey(SITE))).toBeNull();
  });

  it("removes files left under the live prefix when no state was recorded", async () => {
    const store = new MemoryBlobStore();
    await store.put(`${LIVE}stray.html`, text.encode("<p>Old</p>"));
    await store.put(`${LIVE}index.html`, text.encode("<p>Old home</p>"));
    const first = await snapshotOf(store, "a", site());
    const synced = await syncLive(store, { siteId: SITE, storagePrefix: first });
    expect(synced.first).toBe(true);
    expect(synced.populated).toBe(true);
    expect(await liveKeys(store)).toEqual([
      SCRIPT,
      "about/index.html",
      "assets/a.css",
      "index.html"
    ]);
    expect(await liveText(store, "index.html")).toBe(page("<p>Home</p>"));
  });

  it("serves from the out/ tree of a snapshot built before shared outputs", async () => {
    const store = new MemoryBlobStore();
    const prefix = `snapshots/${SITE}/old/`;
    await store.put(`${outputPrefix(prefix)}index.html`, text.encode("<p>Old build</p>"));
    await store.put(`${outputPrefix(prefix)}assets/a.css`, text.encode("body{}"));
    await store.put(
      manifestKey(prefix),
      text.encode(
        JSON.stringify({ files: { "index.html": "a".repeat(64), "assets/a.css": "b".repeat(64) } })
      )
    );
    const synced = await syncLive(store, { siteId: SITE, storagePrefix: prefix });
    expect(synced.changed.sort()).toEqual(["assets/a.css", "index.html"]);
    expect(await liveText(store, "index.html")).toBe("<p>Old build</p>");
    expect((await store.get(`${LIVE}assets/a.css`))?.contentType).toBe("text/css; charset=utf-8");
  });

  it("refuses a snapshot that has not been built", async () => {
    const store = new MemoryBlobStore();
    await expect(
      syncLive(store, { siteId: SITE, storagePrefix: `snapshots/${SITE}/none/` })
    ).rejects.toThrow(/not been built/);
    expect(await liveKeys(store)).toEqual([]);
  });

  it("keeps two sites apart", async () => {
    const store = new MemoryBlobStore();
    const a = await snapshotOf(store, "a", site());
    await syncLive(store, { siteId: SITE, storagePrefix: a });
    const otherPrefix = "snapshots/other/x/";
    await commitSourceTree(store, {
      siteId: "other",
      storagePrefix: otherPrefix,
      parent: null,
      files: new Map([["index.html", text.encode("<p>Other</p>")]])
    });
    await materializeOutput({ store, siteId: "other", storagePrefix: otherPrefix });
    await syncLive(store, { siteId: "other", storagePrefix: otherPrefix });
    expect(await liveText(store, "index.html")).toBe(page("<p>Home</p>"));
    expect(decode.decode((await store.get(`${livePrefix("other")}index.html`))?.body)).toBe(
      page("<p>Other</p>")
    );
  });
});
