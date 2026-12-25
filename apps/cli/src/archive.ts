import { closeStream } from "@flagstage/storage";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { pipeline as transfer } from "node:stream/promises";
import { Readable, pipeline } from "node:stream";
import { createGzip } from "node:zlib";

function splitName(name: string): { name: string; prefix: string } {
  if (name.length <= 100) return { name, prefix: "" };
  const slash = name.lastIndexOf("/", 155);
  if (slash <= 0 || name.length - slash - 1 > 100) {
    throw new Error(`Archive path is too long: ${name}`);
  }
  return { name: name.slice(slash + 1), prefix: name.slice(0, slash) };
}

function header(path: string, size: number): Buffer {
  const parts = splitName(path);
  const buf = Buffer.alloc(512);
  buf.write(parts.name, 0, 100, "utf8");
  buf.write("0000644\0", 100, "ascii");
  buf.write("0000000\0", 108, "ascii");
  buf.write("0000000\0", 116, "ascii");
  buf.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  buf.write(
    `${Math.floor(Date.now() / 1000)
      .toString(8)
      .padStart(11, "0")}\0`,
    136,
    "ascii"
  );
  buf.write("        ", 148, "ascii");
  buf.write("0", 156, "ascii");
  buf.write("ustar\0", 257, "ascii");
  buf.write("00", 263, "ascii");
  if (parts.prefix) buf.write(parts.prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of buf) sum += byte;
  buf.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return buf;
}

/** ustar archive, gzip-compressed. Paths may use a directory prefix. */

export function packTarGz(
  files: Array<{
    name: string;
    open: () => Promise<{ size: number; body: AsyncIterable<Uint8Array> } | null>;
  }>
) {
  let active: AsyncIterable<Uint8Array> | undefined;
  async function* tar() {
    for (const file of files) {
      const object = await file.open();
      if (!object) throw new Error("Missing archive file " + file.name);
      active = object.body;
      let size = 0;
      try {
        if (object.size < 0 || object.size > 0o77777777777)
          throw new Error("Invalid tar entry size");
        yield header(file.name, object.size);
        for await (const chunk of object.body) {
          size += chunk.length;
          yield chunk;
        }
        if (size !== object.size) throw new Error("Incomplete archive file " + file.name);
      } finally {
        if (!size && active) await closeStream(object.body);
        active = undefined;
      }
      const extra = (512 - (size % 512)) % 512;
      if (extra) yield Buffer.alloc(extra);
    }
    yield Buffer.alloc(1024);
  }
  const archive = pipeline(Readable.from(tar(), { objectMode: false }), createGzip(), () => {});
  // An async generator cannot return while it is awaiting the next network read.
  archive.once("close", () => {
    if (active) void closeStream(active).catch(() => undefined);
    active = undefined;
  });
  return archive;
}

// Only replace a previous export after gzip and the destination have finished.
export async function writeArchive(path: string, body: Readable) {
  const partial = path + "." + randomUUID();
  try {
    await transfer(body, createWriteStream(partial, { flags: "wx", mode: 0o600 }));
    await rename(partial, path);
  } finally {
    await rm(partial, { force: true });
  }
}
