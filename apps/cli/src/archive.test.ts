import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { packTarGz } from "./archive";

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
