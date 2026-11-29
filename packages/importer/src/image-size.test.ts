import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { imageSize } from "./image-size";

const ENCODER = new TextEncoder();
const bytes = (...values: number[]) => Uint8Array.from(values);
const pad = (head: number[], length: number) => {
  const out = new Uint8Array(length);
  out.set(head);
  return out;
};

function png(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(out.buffer).setUint32(16, width);
  new DataView(out.buffer).setUint32(20, height);
  return out;
}

describe("imageSize", () => {
  it("reads a PNG", () => {
    expect(imageSize(png(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it("reads a GIF", () => {
    expect(
      imageSize(pad([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x01, 0x10, 0x00], 16))
    ).toEqual({ width: 288, height: 16 });
  });

  it("reads a JPEG past other segments", () => {
    const jpeg = bytes(
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x04,
      0x00,
      0x00,
      0xff,
      0xc0,
      0x00,
      0x0b,
      0x08,
      0x02,
      0x58,
      0x03,
      0x20,
      0x03,
      0x01,
      0x22,
      0x00
    );
    expect(imageSize(jpeg)).toEqual({ width: 800, height: 600 });
  });

  it("gives a JPEG's size as shown, after its EXIF rotation", async () => {
    const photo = sharp({
      create: { width: 400, height: 300, channels: 3, background: "#336699" }
    }).jpeg();
    for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const body = new Uint8Array(await photo.clone().withMetadata({ orientation }).toBuffer());
      const shown = await sharp(body).rotate().toBuffer({ resolveWithObject: true });
      expect(imageSize(body), `orientation ${orientation}`).toEqual({
        width: shown.info.width,
        height: shown.info.height
      });
    }
    const bigEndian = bytes(
      ...[0xff, 0xd8, 0xff, 0xe1, 0x00, 0x22],
      ...[...ENCODER.encode("Exif\0\0")],
      ...[0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08],
      ...[0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00],
      ...[0x00, 0x00, 0x00, 0x00],
      ...[0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0x01, 0x22, 0x00]
    );
    expect(imageSize(bigEndian)).toEqual({ width: 600, height: 800 });
  });

  it("reads lossy, lossless, and extended WebP", () => {
    const riff = (kind: string) => [
      0x52,
      0x49,
      0x46,
      0x46,
      0,
      0,
      0,
      0,
      0x57,
      0x45,
      0x42,
      0x50,
      ...[...kind].map((c) => c.charCodeAt(0))
    ];
    const lossy = pad(riff("VP8 "), 40);
    lossy.set([0x40, 0x01, 0xf0, 0x00], 26);
    expect(imageSize(lossy)).toEqual({ width: 320, height: 240 });
    const lossless = pad(riff("VP8L"), 40);
    lossless.set([0x2f, 0x3f, 0xc1, 0x3b, 0x00], 20);
    expect(imageSize(lossless)).toEqual({ width: 320, height: 240 });
    const extended = pad(riff("VP8X"), 40);
    extended.set([0x3f, 0x01, 0x00, 0xef, 0x00, 0x00], 24);
    expect(imageSize(extended)).toEqual({ width: 320, height: 240 });
  });

  it("gives null for text, an SVG, and a cut-off file", () => {
    expect(imageSize(new TextEncoder().encode("<svg width='10' height='10'/>"))).toBeNull();
    expect(imageSize(bytes(0x89, 0x50, 0x4e))).toBeNull();
    expect(imageSize(new Uint8Array())).toBeNull();
  });
});
