import { gzipSync, gunzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { ContentGraph } from "./graph";
import { decodeStore, encodeStore } from "./state";

it("starts gzip output before consuming all entries and preserves the legacy JSON shape", async () => {
  let produced = 0;
  function* entries() {
    for (let i = 0; i < 128; i++) {
      produced++;
      yield { sys: { type: "Entry", id: String(i) }, fields: { title: { en: "a".repeat(65536) } } };
    }
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeStore(entries(), [])) {
    if (!chunks.length) expect(produced).toBeLessThan(128);
    chunks.push(chunk);
  }
  const parsed = JSON.parse(gunzipSync(Buffer.concat(chunks)).toString());
  expect(parsed.entries).toHaveLength(128);
  expect(parsed.assets).toEqual([]);
});

it("reads legacy sync data in pieces and discards partial entries on a broken transfer", async () => {
  const entry = { sys: { id: "one", type: "Entry" }, fields: { title: { en: "✓".repeat(20000) } } };
  const asset = { sys: { id: "two", type: "Asset" }, fields: {} };
  const bytes = gzipSync(JSON.stringify({ entries: [entry], assets: [asset] }));
  for (const truncated of [false, true]) {
    const graph = new ContentGraph([], undefined);
    const source = Readable.from([
      bytes.subarray(0, 21),
      bytes.subarray(21, truncated ? -4 : undefined)
    ]);
    expect(await decodeStore(source, graph)).toBe(!truncated);
    expect(graph.entries.get("one")).toEqual(truncated ? undefined : entry);
    expect(graph.assets.get("two")).toEqual(truncated ? undefined : asset);
  }
});
