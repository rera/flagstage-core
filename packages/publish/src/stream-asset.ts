import { createHash, randomUUID } from "node:crypto";
import {
  blobKey,
  verifiedChunks,
  writeStream,
  type BlobStore,
  type SourceEntry
} from "@flagstage/storage";

const marker = Buffer.from("<!--#include");
const type = "application/octet-stream";

// Scan every extension. Keep only enough bytes to recognize a split marker.
// Most files need no second read and no write.
export async function streamAsset(
  store: BlobStore,
  pool: string,
  ref: SourceEntry & { key: string },
  expand: (directive: string) => Promise<string>
) {
  let tail = Buffer.alloc(0);
  let found = false;
  for await (const chunk of verifiedChunks(store, ref)) {
    if (ref.downloadType || found) continue;
    const edge = Buffer.concat([tail, chunk.subarray(0, marker.length)]);
    found =
      edge.includes(marker) ||
      Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length).includes(marker);
    tail = Buffer.from((chunk.length >= marker.length ? chunk : edge).subarray(1 - marker.length));
  }
  if (!found) {
    const target = blobKey(pool, ref.hash);
    if (ref.key !== target) await store.copy(ref.key, target, { contentType: type });
    return ref.hash;
  }
  const digest = createHash("sha256");
  async function* rewritten() {
    let pending = Buffer.alloc(0);
    for await (const chunk of verifiedChunks(store, ref)) {
      let bytes = Buffer.concat([pending, chunk]);
      for (;;) {
        const start = bytes.indexOf(marker);
        if (start === -1) {
          const keep = Math.max(0, bytes.length - marker.length + 1);
          yield bytes.subarray(0, keep);
          pending = Buffer.from(bytes.subarray(keep));
          break;
        }
        if (start) yield bytes.subarray(0, start);
        bytes = bytes.subarray(start);
        const end = bytes.indexOf("-->", marker.length);
        if (end === -1) {
          if (bytes.length > 65536) throw new Error("Include directive is too long");
          pending = Buffer.from(bytes);
          break;
        }
        yield Buffer.from(await expand(bytes.subarray(0, end + 3).toString()));
        bytes = bytes.subarray(end + 3);
      }
    }
    if (pending.includes(marker)) throw new Error("Unclosed include in " + ref.key);
    yield pending;
  }
  async function* hashed() {
    for await (const bytes of rewritten()) {
      digest.update(bytes);
      yield bytes;
    }
  }
  const staging = pool + "staging/" + randomUUID();
  try {
    await writeStream(store, staging, hashed(), type);
    const hash = digest.digest("hex");
    await store.copy(staging, blobKey(pool, hash), { contentType: type });
    return hash;
  } finally {
    await store.delete(staging);
  }
}
