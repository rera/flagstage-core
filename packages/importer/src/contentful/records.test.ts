import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MemoryBlobStore } from "@flagstage/storage";
import { expect, it } from "vitest";
import { harness } from "./fixtures/harness";
import { ContentGraph } from "./graph";
import { Records } from "./records";

it("bounds retained heap and buffers as initial, repeat and query imports grow tenfold", async () => {
  const script = fileURLToPath(new URL("./fixtures/retained-memory.ts", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--expose-gc",
    "--import",
    "tsx",
    script
  ]);
  const [small, large] = JSON.parse(stdout);
  for (let i = 0; i < 3; i++) expect(large[i] - small[i]).toBeLessThan(12 * 1024 * 1024);
}, 120000);

it("removes staged records even when storage fails after accepting a batch", async () => {
  class Interrupted extends MemoryBlobStore {
    override async put(key: string, body: Uint8Array, type?: string) {
      await super.put(key, body, type);
      if (key.includes("/records/")) throw new Error("interrupted write");
    }
  }
  const store = new Interrupted();
  await expect(harness().run({}, { store })).rejects.toThrow("interrupted write");
  expect(store.objects.size).toBe(0);
});

it("reads updated records across batches without following a whole chain of links", async () => {
  const store = new MemoryBlobStore();
  const records = new Records(store);
  const graph = new ContentGraph(
    [{ code: "en", default: true, fallbackCode: null }],
    undefined,
    new Map(),
    records
  );
  for (let i = 0; i < 50; i++) {
    await records.addEntry({
      sys: { id: String(i), type: "Entry" },
      fields: {
        body: { en: "a".repeat(32768) },
        next: { en: { sys: { type: "Link", linkType: "Entry", id: String(i + 1) } } },
        picture: { en: { sys: { type: "Link", linkType: "Asset", id: "picture" } } }
      }
    });
  }
  await records.addAsset({
    sys: { id: "picture", type: "Asset" },
    fields: { title: { en: "old" } }
  });
  await records.flush();
  await records.addAsset({
    sys: { id: "picture", type: "Asset" },
    fields: { title: { en: "updated" } }
  });
  await graph.prepare("0", () => {
    graph.entry("1");
    graph.asset("picture");
  });
  expect(graph.entry("1")).toBeDefined();
  expect(graph.entry("49")).toBeUndefined();
  expect(graph.asset("picture")?.title).toBe("updated");
  await graph.prepare("49");
  expect(graph.entry("0")).toBeUndefined();
  await records.dispose();
  expect(store.objects.size).toBe(0);
});
