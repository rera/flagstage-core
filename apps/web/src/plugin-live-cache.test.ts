import { describe, expect, it } from "vitest";

import { PLUGINS_PATH } from "@flagstage/plugins";
import {
  MemoryBlobStore,
  commitSourceTree,
  snapshotPrefix,
  sourcePrefix
} from "@flagstage/storage";

import { livePluginsCacheHit, readSnapshotPluginsFile } from "./plugin-live-cache";

describe("livePluginsCacheHit", () => {
  const file = { version: 1 as const, plugins: {} };

  it("uses a cached file only for the snapshot that supplied it", () => {
    const entry = { snapshotId: "snapshot-1", file };

    expect(livePluginsCacheHit(entry, "snapshot-1")).toBe(file);
    expect(livePluginsCacheHit(entry, "snapshot-2")).toBeNull();
  });
});

describe("readSnapshotPluginsFile", () => {
  const encoder = new TextEncoder();
  const config = JSON.stringify({ version: 1, plugins: { forms: { enabled: false } } });

  it("reads the plugin config of a manifest snapshot", async () => {
    const store = new MemoryBlobStore();
    const storagePrefix = snapshotPrefix("site-1", "snap-1");
    await commitSourceTree(store, {
      siteId: "site-1",
      storagePrefix,
      parent: null,
      files: new Map([
        ["index.html", encoder.encode("<p>hi</p>")],
        [PLUGINS_PATH, encoder.encode(config)]
      ])
    });

    expect(await readSnapshotPluginsFile(store, storagePrefix)).toEqual({
      version: 1,
      plugins: { forms: { enabled: false } }
    });
  });

  it("reads the plugin config of a snapshot stored as a src/ tree", async () => {
    const store = new MemoryBlobStore();
    const storagePrefix = snapshotPrefix("site-1", "snap-old");
    await store.put(`${sourcePrefix(storagePrefix)}index.html`, encoder.encode("<p>hi</p>"));
    await store.put(`${sourcePrefix(storagePrefix)}${PLUGINS_PATH}`, encoder.encode(config));

    expect((await readSnapshotPluginsFile(store, storagePrefix)).plugins.forms?.enabled).toBe(
      false
    );
  });

  it("is an empty config when the snapshot has none", async () => {
    const store = new MemoryBlobStore();
    const storagePrefix = snapshotPrefix("site-1", "snap-2");
    await commitSourceTree(store, {
      siteId: "site-1",
      storagePrefix,
      parent: null,
      files: new Map([["index.html", encoder.encode("<p>hi</p>")]])
    });

    expect(await readSnapshotPluginsFile(store, storagePrefix)).toEqual({
      version: 1,
      plugins: {}
    });
  });
});
