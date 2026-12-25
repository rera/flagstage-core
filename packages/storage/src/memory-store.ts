import { streamOf, collect, openStream, writeStream } from "./streams";
import { contentTypeForKey } from "./content-type";
import type { BlobStore, StoredObject } from "./types";

/**
 * In-process store for tests and benchmarks. Nothing is written to disk.
 * `copyOnRead` hands out a fresh buffer for every read, as a remote store does,
 * so a benchmark pays for the memory a caller holds on to.
 */
export class MemoryBlobStore implements BlobStore {
  readonly objects = new Map<string, StoredObject>();

  constructor(private readonly copyOnRead = false) {}

  async put(key: string, body: Uint8Array, contentType?: string): Promise<void> {
    this.objects.set(key, { body, contentType: contentType ?? contentTypeForKey(key) });
  }

  async getStream(key: string) {
    const object = await this.get(key);
    return object && streamOf(object.body, object.contentType);
  }
  async putStream(key: string, body: AsyncIterable<Uint8Array>, contentType?: string) {
    await this.put(key, await collect(body), contentType);
  }
  async get(key: string): Promise<StoredObject | null> {
    const object = this.objects.get(key) ?? null;
    if (!object || !this.copyOnRead) return object;
    return { body: new Uint8Array(object.body), contentType: object.contentType };
  }

  async list(prefix: string): Promise<Array<{ key: string; size: number }>> {
    const out: Array<{ key: string; size: number }> = [];
    for (const [key, object] of this.objects) {
      if (key.startsWith(prefix)) out.push({ key, size: object.body.byteLength });
    }
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async copy(fromKey: string, toKey: string, options?: { contentType?: string }): Promise<void> {
    const object = this.objects.get(fromKey);
    if (!object) throw new Error(`Missing ${fromKey}`);
    this.objects.set(toKey, {
      body: object.body,
      contentType: options?.contentType ?? object.contentType
    });
  }
}

export type OperationCounts = {
  get: number;
  put: number;
  copy: number;
  list: number;
  delete: number;
  bytesRead: number;
  bytesWritten: number;
};

/**
 * Wraps a store and counts requests, so a test can assert how many objects an
 * operation touches. `puts` and `deletes` record keys, in call order.
 */
export class CountingBlobStore implements BlobStore {
  counts: OperationCounts = emptyCounts();
  puts: string[] = [];
  deletes: string[] = [];
  copies: string[] = [];
  private inflight = 0;
  peakInflight = 0;
  /** Highest heap plus buffer memory seen at any request since the last reset. Only sampled when asked for. */
  peakHeapBytes = 0;

  constructor(
    readonly inner: BlobStore,
    private readonly sampleHeap = false
  ) {}

  async getStream(key: string) {
    this.counts.get++;
    const object = await this.track(() => openStream(this.inner, key));
    if (object) this.counts.bytesRead += object.size;
    return object;
  }
  async putStream(key: string, body: AsyncIterable<Uint8Array>, contentType?: string) {
    this.counts.put++;
    this.puts.push(key);
    const counts = this.counts;
    async function* measured() {
      for await (const chunk of body) {
        counts.bytesWritten += chunk.length;
        yield chunk;
      }
    }
    await this.track(() =>
      writeStream(this.inner, key, measured(), contentType ?? contentTypeForKey(key))
    );
  }
  reset(): void {
    this.peakHeapBytes = 0;
    this.counts = emptyCounts();
    this.puts = [];
    this.deletes = [];
    this.copies = [];
    this.peakInflight = 0;
  }

  /** Requests of every kind except `list`, which is one call however many keys it returns. */
  get objectRequests(): number {
    return this.counts.get + this.counts.put + this.counts.copy + this.counts.delete;
  }

  private async track<T>(run: () => Promise<T>): Promise<T> {
    if (this.sampleHeap) this.sample();
    this.inflight += 1;
    this.peakInflight = Math.max(this.peakInflight, this.inflight);
    try {
      return await run();
    } finally {
      this.inflight -= 1;
      if (this.sampleHeap) this.sample();
    }
  }

  private sample(): void {
    const usage = process.memoryUsage();
    this.peakHeapBytes = Math.max(this.peakHeapBytes, usage.heapUsed + usage.external);
  }

  put(key: string, body: Uint8Array, contentType?: string): Promise<void> {
    this.counts.put += 1;
    this.counts.bytesWritten += body.byteLength;
    this.puts.push(key);
    return this.track(() => this.inner.put(key, body, contentType));
  }

  async get(key: string): Promise<StoredObject | null> {
    this.counts.get += 1;
    const object = await this.track(() => this.inner.get(key));
    if (object) this.counts.bytesRead += object.body.byteLength;
    return object;
  }

  list(prefix: string): Promise<Array<{ key: string; size: number }>> {
    this.counts.list += 1;
    return this.track(() => this.inner.list(prefix));
  }

  delete(key: string): Promise<void> {
    this.counts.delete += 1;
    this.deletes.push(key);
    return this.track(() => this.inner.delete(key));
  }

  copy(fromKey: string, toKey: string, options?: { contentType?: string }): Promise<void> {
    this.counts.copy += 1;
    this.copies.push(toKey);
    return this.track(() => this.inner.copy(fromKey, toKey, options));
  }
}

function emptyCounts(): OperationCounts {
  return { get: 0, put: 0, copy: 0, list: 0, delete: 0, bytesRead: 0, bytesWritten: 0 };
}
