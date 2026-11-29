import { describe, expect, it } from "vitest";

import { livePluginsCacheHit } from "./plugin-live-cache";

describe("livePluginsCacheHit", () => {
  const file = { version: 1 as const, plugins: {} };

  it("uses a cached file only for the snapshot that supplied it", () => {
    const entry = { snapshotId: "snapshot-1", file };

    expect(livePluginsCacheHit(entry, "snapshot-1")).toBe(file);
    expect(livePluginsCacheHit(entry, "snapshot-2")).toBeNull();
  });
});
