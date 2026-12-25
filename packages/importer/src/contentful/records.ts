import { randomUUID } from "node:crypto";
import { MemoryBlobStore, type BlobStore } from "@flagstage/storage";
import type { Asset, Entry } from "./types";

type Location = { batch: number; offset: number; size: number };
const BATCH_BYTES = 512 * 1024;

// Offsets let a lookup decode just one record, even when the rest of the
// batch contains stale versions superseded by a delta.
export class Records {
  readonly entries = new Map<string, Location & { type: string; createdAt: string }>();
  readonly assets = new Map<string, Location>();
  private readonly prefix: string;
  private batch = 0;
  private parts: Buffer[] = [];
  private size = 0;
  private readonly cache = new Map<number, Uint8Array>();

  constructor(
    private readonly store: BlobStore = new MemoryBlobStore(),
    prefix = ""
  ) {
    this.prefix = prefix + "records/" + randomUUID() + "/";
  }

  private async append(item: Entry | Asset) {
    const bytes = Buffer.from(JSON.stringify(item));
    if (this.size + bytes.length > BATCH_BYTES) await this.flush();
    const location = { batch: this.batch, offset: this.size, size: bytes.length };
    this.parts.push(bytes);
    this.size += bytes.length;
    return location;
  }

  async addEntry(entry: Entry) {
    this.entries.set(entry.sys.id, {
      ...(await this.append(entry)),
      type: entry.sys.contentType?.sys.id ?? "",
      createdAt: entry.sys.createdAt ?? ""
    });
  }

  async addAsset(asset: Asset) {
    this.assets.set(asset.sys.id, await this.append(asset));
  }

  async flush() {
    if (!this.size) return;
    const key = this.prefix + this.batch++;
    const bytes = Buffer.concat(this.parts);
    this.parts = [];
    this.size = 0;
    await this.store.put(key, bytes, "application/octet-stream");
  }

  async read<T extends Entry | Asset>({ batch, offset, size }: Location): Promise<T> {
    if (batch === this.batch) await this.flush();
    let bytes = this.cache.get(batch);
    if (!bytes) {
      const object = await this.store.get(this.prefix + batch);
      if (!object) throw new Error("Missing Contentful import records");
      bytes = object.body;
      if (bytes.length <= BATCH_BYTES) {
        if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(batch, bytes);
      }
    }
    return JSON.parse(new TextDecoder().decode(bytes.subarray(offset, offset + size))) as T;
  }

  async dispose() {
    this.cache.clear();
    let failure;
    for (let batch = 0; batch < this.batch; batch++) {
      try {
        await this.store.delete(this.prefix + batch);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }
}
