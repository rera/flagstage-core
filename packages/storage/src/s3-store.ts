import {
  AbortMultipartUploadCommand,
  CreateMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  UploadPartCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client
} from "@aws-sdk/client-s3";

import { contentTypeForKey } from "./content-type";
import { collect, streamOf } from "./streams";
import { assertSafeKey } from "./paths";
import type { BlobStore, StoredObject } from "./types";

const PART_BYTES = 5 * 1024 * 1024;

export class S3BlobStore implements BlobStore {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string
  ) {}

  async put(key: string, body: Uint8Array, contentType?: string): Promise<void> {
    if (body.length >= PART_BYTES)
      return this.putStream(
        key,
        streamOf(body, contentType ?? contentTypeForKey(key)).body,
        contentType
      );
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: assertSafeKey(key),
        Body: body,
        ContentType: contentType ?? contentTypeForKey(key)
      })
    );
  }

  async get(key: string): Promise<StoredObject | null> {
    const object = await this.getStream(key);
    return object && { body: await collect(object.body), contentType: object.contentType };
  }

  async putStream(key: string, body: AsyncIterable<Uint8Array>, contentType?: string) {
    const target = { Bucket: this.bucket, Key: assertSafeKey(key) };
    const parts: { PartNumber: number; ETag: string }[] = [];
    let UploadId: string | undefined;
    // Reuse one part only after the SDK finishes sending it, including retries.
    const buffer = Buffer.allocUnsafe(PART_BYTES);
    let used = 0;
    const sendPart = async () => {
      if (!UploadId) {
        const created = await this.client.send(
          new CreateMultipartUploadCommand({
            ...target,
            ContentType: contentType ?? contentTypeForKey(key)
          })
        );
        UploadId = created.UploadId;
        if (!UploadId) throw new Error("Missing multipart upload ID");
      }
      const PartNumber = parts.length + 1;
      const { ETag } = await this.client.send(
        new UploadPartCommand({ ...target, UploadId, PartNumber, Body: buffer.subarray(0, used) })
      );
      if (!ETag) throw new Error("Missing multipart ETag");
      parts.push({ PartNumber, ETag });
      used = 0;
    };
    try {
      for await (const chunk of body) {
        for (let offset = 0; offset < chunk.length;) {
          const count = Math.min(buffer.length - used, chunk.length - offset);
          buffer.set(chunk.subarray(offset, offset + count), used);
          offset += count;
          used += count;
          if (used === buffer.length) await sendPart();
        }
      }
      if (!UploadId) return this.put(key, buffer.subarray(0, used), contentType);
      if (used) await sendPart();
      await this.client.send(
        new CompleteMultipartUploadCommand({
          ...target,
          UploadId,
          MultipartUpload: { Parts: parts }
        })
      );
    } catch (error) {
      if (UploadId)
        await this.client.send(new AbortMultipartUploadCommand({ ...target, UploadId }));
      throw error;
    }
  }

  async getStream(key: string) {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: assertSafeKey(key) })
      );
      const bytes = result.Body;
      if (!bytes) return null;
      return {
        body: bytes as AsyncIterable<Uint8Array>,
        size: result.ContentLength ?? -1,
        contentType: result.ContentType ?? contentTypeForKey(key)
      };
    } catch (error) {
      const name = (error as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") return null;
      throw error;
    }
  }

  async list(prefix: string): Promise<Array<{ key: string; size: number }>> {
    const out: Array<{ key: string; size: number }> = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token
        })
      );
      for (const item of page.Contents ?? []) {
        if (item.Key) out.push({ key: item.Key, size: item.Size ?? 0 });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return out;
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: assertSafeKey(key) })
    );
  }

  async copy(fromKey: string, toKey: string, options?: { contentType?: string }): Promise<void> {
    const from = assertSafeKey(fromKey);
    const to = assertSafeKey(toKey);
    try {
      await this.client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: to,
          CopySource: [this.bucket, ...from.split("/")].map(encodeURIComponent).join("/"),
          ...(options?.contentType
            ? { ContentType: options.contentType, MetadataDirective: "REPLACE" as const }
            : {})
        })
      );
    } catch (error) {
      // CopyObject cannot copy a single object above 5 GiB.
      if (
        !(error instanceof Error) ||
        error.name !== "InvalidRequest" ||
        !/copy source.*maximum/i.test(error.message)
      )
        throw error;
      const object = await this.getStream(from);
      if (!object) throw error;
      await this.putStream(to, object.body, options?.contentType ?? object.contentType);
    }
  }
}
