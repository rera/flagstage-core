export type StoredObject = {
  body: Uint8Array;
  contentType: string;
};

export interface BlobStore {
  /** Consume or cancel the body to release the connection. */
  getStream?(key: string): Promise<StoredStream | null>;
  /** Resolves when the final object is visible. A source error aborts the write. */
  putStream?(key: string, body: AsyncIterable<Uint8Array>, contentType?: string): Promise<void>;
  put(key: string, body: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  list(prefix: string): Promise<Array<{ key: string; size: number }>>;
  delete(key: string): Promise<void>;
  /** Server-side copy. Keeps the source content type unless `contentType` is given. */
  copy(fromKey: string, toKey: string, options?: { contentType?: string }): Promise<void>;
}

export type StorageDriver = "fs" | "s3";
export type StoredStream = { body: AsyncIterable<Uint8Array>; contentType: string; size: number };
