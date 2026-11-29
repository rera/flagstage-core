/**
 * Names of the sized copies of an image that a publish makes.
 *
 * A name says everything needed to make the file again: which bytes it came
 * from (the first 16 hex digits of their sha256), how wide it is, and the
 * quality and format. The same bytes at the same settings are the same file
 * however many pages or paths use them, which is how copies are stored once
 * and how a later publish knows a file already exists. Pages that name a
 * variant therefore never need a separate list of what to generate.
 *
 * The files sit under `assets/`, which is served with a one year immutable
 * cache, so a name must never be reused for different bytes.
 */
export const VARIANT_DIR = "assets/img";

/** Smallest width worth making sizes of. Icons and tracking pixels are left alone. */
export const MIN_VARIANT_WIDTH = 128;

/** Widest copy made in a modern format. The original file is still offered at its own size. */
export const MAX_VARIANT_WIDTH = 2560;

export type VariantFormat = "avif" | "webp" | "jpeg" | "png";

export type VariantRef = {
  /** First 16 hex digits of the source's sha256. */
  sha16: string;
  width: number;
  quality: number;
  format: VariantFormat;
};

const EXTENSION: Record<VariantFormat, string> = {
  avif: "avif",
  webp: "webp",
  jpeg: "jpg",
  png: "png"
};

const MIME: Record<VariantFormat, string> = {
  avif: "image/avif",
  webp: "image/webp",
  jpeg: "image/jpeg",
  png: "image/png"
};

export function variantMime(format: VariantFormat): string {
  return MIME[format];
}

export function variantName(ref: VariantRef): string {
  return `${ref.sha16}-${ref.width}-q${ref.quality}.${EXTENSION[ref.format]}`;
}

/** The output key, without a leading slash. */
export function variantKey(ref: VariantRef): string {
  return `${VARIANT_DIR}/${variantName(ref)}`;
}

export function variantUrl(ref: VariantRef): string {
  return `/${variantKey(ref)}`;
}

const NAME = /^([0-9a-f]{16})-(\d{1,5})-q(\d{1,3})\.(avif|webp|jpg|png)$/;
const FORMAT_OF_EXTENSION: Record<string, VariantFormat> = {
  avif: "avif",
  webp: "webp",
  jpg: "jpeg",
  png: "png"
};

export function parseVariantKey(key: string): VariantRef | null {
  if (!key.startsWith(`${VARIANT_DIR}/`)) return null;
  const match = NAME.exec(key.slice(VARIANT_DIR.length + 1));
  if (!match) return null;
  const [, sha16, width, quality, extension] = match;
  const format = FORMAT_OF_EXTENSION[extension ?? ""];
  if (!sha16 || !format) return null;
  const parsed = { sha16, width: Number(width), quality: Number(quality), format };
  return parsed.width > 0 && parsed.quality > 0 && parsed.quality <= 100 ? parsed : null;
}

const MENTION = /\/assets\/img\/[0-9a-f]{16}-\d{1,5}-q\d{1,3}\.(?:avif|webp|jpg|png)(?![\w.-])/g;

/** Every variant a text names, by output key. Pages, stylesheets, and feeds can name them. */
export function variantsIn(text: string): Map<string, VariantRef> {
  const found = new Map<string, VariantRef>();
  if (!text.includes("/assets/img/")) return found;
  for (const match of text.matchAll(MENTION)) {
    const key = match[0].slice(1);
    if (found.has(key)) continue;
    const ref = parseVariantKey(key);
    if (ref) found.set(key, ref);
  }
  return found;
}

export type SourceFormat = "jpeg" | "png" | "webp" | "avif" | "gif" | "svg";

const SOURCE_BY_TYPE: Record<string, SourceFormat> = {
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
  "image/svg+xml": "svg"
};

const SOURCE_BY_EXTENSION: Record<string, SourceFormat> = {
  jpg: "jpeg",
  jpeg: "jpeg",
  png: "png",
  webp: "webp",
  avif: "avif",
  gif: "gif",
  svg: "svg"
};

/** The format of a stored image, from its content type and then its extension. */
export function sourceFormatOf(path: string, contentType?: string): SourceFormat | null {
  const byType = SOURCE_BY_TYPE[(contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? ""];
  if (byType) return byType;
  const extension = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(path)?.[1]?.toLowerCase() ?? "";
  return SOURCE_BY_EXTENSION[extension] ?? null;
}

/** Formats a publish can resize. Animated GIFs, vectors, and AVIF are served as they are. */
export function resizableFormat(format: SourceFormat | null): VariantFormat | null {
  return format === "jpeg" || format === "png" || format === "webp" ? format : null;
}

/**
 * The widths to offer for an image: every breakpoint narrower than the image,
 * then the image's own width, so a copy is never enlarged.
 */
export function plannedWidths(breakpoints: readonly number[], intrinsic: number): number[] {
  const narrower = [...new Set(breakpoints)].filter((width) => width < intrinsic);
  narrower.sort((a, b) => a - b);
  return [...narrower, intrinsic];
}

/** AVIF reaches the same look at a lower number than JPEG and WebP. */
export function qualityFor(format: VariantFormat, quality: number): number {
  return format === "avif" ? Math.max(1, quality - 20) : quality;
}
