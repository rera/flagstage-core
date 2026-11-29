import { describe, expect, it } from "vitest";

import { MemoryBlobStore, blobKey, blobPrefix, hashBytes, manifestKey } from "@flagstage/storage";

import { edgeActionFor } from "./edge-serve";

const encoder = new TextEncoder();

describe("edgeActionFor", () => {
  it("reads edge rules from a content-addressed output manifest", async () => {
    const store = new MemoryBlobStore();
    const storagePrefix = "snapshots/site/edge-test/";
    const pool = blobPrefix("site");
    const body = encoder.encode(
      JSON.stringify({
        version: 1,
        rules: [
          {
            kind: "query-rewrite",
            path: "/news",
            param: "page",
            mode: "page",
            to: "/news/page/{n}/"
          }
        ]
      })
    );
    const hash = hashBytes(body);
    await store.put(blobKey(pool, hash), body, "application/json");
    await store.put(
      manifestKey(storagePrefix),
      encoder.encode(
        JSON.stringify({
          blobs: pool,
          files: { "_flagstage/edge.json": hash }
        })
      ),
      "application/json"
    );

    await expect(
      edgeActionFor(store, storagePrefix, new Request("https://example.test/news?page=2"), "/news")
    ).resolves.toEqual({ type: "rewrite", path: "/news/page/2/" });
  });
});
