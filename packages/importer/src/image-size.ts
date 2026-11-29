export type ImageSize = { width: number; height: number };

const u16be = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number) =>
  (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, at: number) => u16be(b, at) * 65536 + u16be(b, at + 2);
const ascii = (b: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...b.slice(at, at + length));

/**
 * Whether an EXIF segment turns the image a quarter (orientation 5 to 8).
 * Browsers draw it turned, so its shown width is its stored height.
 */
function quarterTurned(bytes: Uint8Array, start: number, end: number): boolean {
  if (ascii(bytes, start, 6) !== "Exif\0\0") return false;
  const tiff = start + 6;
  const order = ascii(bytes, tiff, 2);
  if (order !== "II" && order !== "MM") return false;
  const u16 = (at: number) => (order === "II" ? u16le(bytes, at) : u16be(bytes, at));
  const u32 = (at: number) =>
    order === "II" ? u16le(bytes, at) + u16le(bytes, at + 2) * 65536 : u32be(bytes, at);
  const ifd = tiff + u32(tiff + 4);
  const count = u16(ifd);
  for (let n = 0; n < count; n += 1) {
    const entry = ifd + 2 + n * 12;
    if (entry + 12 > end) return false;
    if (u16(entry) === 0x0112) {
      const orientation = u16(entry + 8);
      return orientation >= 5 && orientation <= 8;
    }
  }
  return false;
}

function jpeg(bytes: Uint8Array): ImageSize | null {
  let at = 2;
  let turned = false;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) {
      at += 1;
      continue;
    }
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      const height = u16be(bytes, at + 5);
      const width = u16be(bytes, at + 7);
      return turned ? { width: height, height: width } : { width, height };
    }
    const length = u16be(bytes, at + 2);
    if (marker === 0xe1 && !turned) turned = quarterTurned(bytes, at + 4, at + 2 + length);
    at += 2 + length;
  }
  return null;
}

function webp(bytes: Uint8Array): ImageSize | null {
  const kind = ascii(bytes, 12, 4);
  if (kind === "VP8 ") {
    return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
  }
  if (kind === "VP8L") {
    const bits = (bytes[21] ?? 0) | ((bytes[22] ?? 0) << 8) | ((bytes[23] ?? 0) << 16);
    const more = bytes[24] ?? 0;
    return {
      width: 1 + (bits & 0x3fff),
      height: 1 + (((bits >> 14) & 0x3ff) | ((more & 0xf) << 10))
    };
  }
  if (kind === "VP8X") return { width: 1 + u24le(bytes, 24), height: 1 + u24le(bytes, 27) };
  return null;
}

/**
 * Pixel size of a PNG, GIF, JPEG, or WebP from its header, as a browser
 * shows it: a JPEG's EXIF rotation is applied. Null for anything else.
 */
export function imageSize(bytes: Uint8Array): ImageSize | null {
  let size: ImageSize | null = null;
  if (bytes.length > 24 && ascii(bytes, 1, 3) === "PNG") {
    size = { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  } else if (bytes.length > 10 && ascii(bytes, 0, 3) === "GIF") {
    size = { width: u16le(bytes, 6), height: u16le(bytes, 8) };
  } else if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    size = jpeg(bytes);
  } else if (bytes.length > 30 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    size = webp(bytes);
  }
  return size && size.width > 0 && size.height > 0 ? size : null;
}
