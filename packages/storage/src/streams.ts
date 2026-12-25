import { Readable } from "node:stream";
import type { BlobStore, StoredStream } from "./types";

// Older, third-party stores may only implement the byte API.
export async function openStream(store: BlobStore, key: string): Promise<StoredStream | null> {
  if (store.getStream) return store.getStream(key);
  const object = await store.get(key);
  return object && streamOf(object.body, object.contentType);
}

export function streamOf(bytes: Uint8Array, contentType: string): StoredStream {
  return {
    size: bytes.byteLength,
    contentType,
    body: (async function* () {
      yield bytes;
    })()
  };
}

export async function collect(body: AsyncIterable<Uint8Array>, limit = Infinity) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error("Object exceeds the working size limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function writeStream(
  store: BlobStore,
  key: string,
  body: AsyncIterable<Uint8Array>,
  contentType: string
) {
  if (store.putStream) return store.putStream(key, body, contentType);
  return store.put(key, await collect(body), contentType);
}

// Returning a Node iterator before its first read leaves the socket open.
export async function closeStream(body: AsyncIterable<Uint8Array>) {
  if (body instanceof Readable) body.destroy();
  else await body[Symbol.asyncIterator]().return?.();
}
