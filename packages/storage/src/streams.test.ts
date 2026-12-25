import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import type { S3Client } from "@aws-sdk/client-s3";
import { it, expect } from "vitest";
import { S3BlobStore, FsBlobStore, collect } from "./index";

const MiB = 1024 * 1024;
function remote(
  send: (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => Promise<unknown>
) {
  return new S3BlobStore({ send } as unknown as S3Client, "test");
}

it("applies backpressure to a multi-GB S3 download and upload with a single part in memory", async () => {
  const chunk = Buffer.alloc(MiB);
  const count = 2051;
  let produced = 0;
  let sent = 0;
  let peak = 0;
  const start = process.memoryUsage().arrayBuffers;
  const commands: string[] = [];
  const store = remote(async ({ constructor, input }) => {
    commands.push(constructor.name);
    switch (constructor.name) {
      case "GetObjectCommand":
        return {
          Body: (async function* () {
            for (let i = 0; i < count; i++) {
              produced++;
              peak = Math.max(peak, produced - sent);
              yield chunk;
            }
          })(),
          ContentType: "video/mp4",
          ContentLength: count * MiB
        };
      case "CreateMultipartUploadCommand":
        expect(input.ContentType).toBe("video/mp4");
        return { UploadId: "one" };
      case "UploadPartCommand":
        expect(input.PartNumber).toBe(Math.floor(sent / 5) + 1);
        sent += (input.Body as Buffer).length / MiB;
        expect(process.memoryUsage().arrayBuffers - start).toBeLessThan(32 * MiB);
        return { ETag: String(sent) };
      case "CompleteMultipartUploadCommand":
        expect(input.MultipartUpload).toMatchObject({
          Parts: expect.arrayContaining([{ PartNumber: 411, ETag: "2051" }])
        });
        return {};
      default:
        throw new Error(constructor.name);
    }
  });
  const object = await store.getStream("input");
  expect(produced).toBe(0);
  if (!object) throw new Error("missing input");
  await store.putStream("output", object.body, object.contentType);
  expect(peak).toBe(5);
  expect(sent).toBe(count);
  expect(commands.at(-1)).toBe("CompleteMultipartUploadCommand");
});

it.each(["source", "UploadPartCommand", "CompleteMultipartUploadCommand"])(
  "aborts on %s failure",
  async (failure) => {
    const commands: string[] = [];
    const store = remote(async (cmd) => {
      commands.push(cmd.constructor.name);
      if (cmd.constructor.name === failure) throw new Error("interrupted");
      return { UploadId: "one", ETag: "etag" };
    });
    let closed = false;
    async function* chunks() {
      try {
        yield Buffer.alloc(5 * MiB);
        if (failure === "source") throw new Error("interrupted");
      } finally {
        closed = true;
      }
    }
    await expect(store.putStream("media", chunks())).rejects.toThrow("interrupted");
    expect(commands.at(-1)).toBe("AbortMultipartUploadCommand");
    expect(closed).toBe(true);
  }
);

it("keeps the old filesystem object and removes partial writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "stream-test-"));
  try {
    const fs = new FsBlobStore(dir);
    await fs.putStream("image", Readable.from([Buffer.from("before")]), "image/png");
    async function* broken() {
      yield Buffer.alloc(1024);
      throw new Error("broken");
    }
    await expect(fs.putStream("image", broken())).rejects.toThrow("broken");
    expect((await readdir(dir)).sort()).toEqual(["_meta.json", "image"]);
    const saved = await fs.getStream("image");
    if (!saved) throw new Error("missing");
    expect(saved.contentType).toBe("image/png");
    expect((await collect(saved.body)).toString()).toBe("before");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

it("handles empty streams, missing objects and the large-copy fallback", async () => {
  const sent: string[] = [];
  const store = remote(async (cmd) => {
    const name = cmd.constructor.name;
    sent.push(name);
    if (name === "CopyObjectCommand") {
      expect(cmd.input.CopySource).toBe("test/files/a%23b%3F");
      throw Object.assign(new Error("Copy source exceeds maximum size"), {
        name: "InvalidRequest"
      });
    }
    if (name === "GetObjectCommand") {
      if (cmd.input.Key === "missing") throw Object.assign(new Error(), { name: "NoSuchKey" });
      return { Body: Readable.from([Buffer.from("data")]), ContentType: "image/png" };
    }
    expect(name).toBe("PutObjectCommand");
    expect(cmd.input.ContentType).toBe("image/png");
    expect((cmd.input.Body as Buffer).toString()).toBe(cmd.input.Key === "empty" ? "" : "data");
    return {};
  });
  expect(await store.getStream("missing")).toBeNull();
  await store.putStream("empty", Readable.from([]), "image/png");
  await store.copy("files/a#b?", "copy");
  expect(sent).toEqual([
    "GetObjectCommand",
    "PutObjectCommand",
    "CopyObjectCommand",
    "GetObjectCommand",
    "PutObjectCommand"
  ]);
});
