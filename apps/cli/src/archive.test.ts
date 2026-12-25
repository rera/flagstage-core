import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable, PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { packTarGz, writeArchive } from "./archive";

it("stops an export when a stored file is truncated", async () => {
  const body = packTarGz([
    {
      name: "files/film.mp4",
      open: async () => ({
        size: 42,
        body: (async function* () {
          yield Buffer.from("partial");
        })()
      })
    }
  ]);
  await expect(buffer(body)).rejects.toThrow("Incomplete archive file");
});

it("preserves an existing export and releases an unopened download on failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "export-"));
  try {
    const path = join(dir, "site.tgz");
    await writeFile(path, "original");
    const body = Readable.from(["data"]);
    const archive = packTarGz([{ name: "x".repeat(101), open: async () => ({ body, size: 4 }) }]);
    await expect(writeArchive(path, archive)).rejects.toThrow("too long");
    expect(body.destroyed).toBe(true);
    expect(await readFile(path, "utf8")).toBe("original");
    expect(await readdir(dir)).toEqual(["site.tgz"]);
    await writeArchive(path, Readable.from(["replacement"]));
    expect(await readFile(path, "utf8")).toBe("replacement");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("closes a pending object read when the export destination closes", async () => {
  const body = new PassThrough();
  const archive = packTarGz([{ name: "file", open: async () => ({ size: 100, body }) }]);
  body.write(Buffer.from("a"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const closed = new Promise<void>((resolve) => body.once("close", resolve));
  archive.destroy();
  await closed;
  expect(body.destroyed).toBe(true);
}, 3000);
