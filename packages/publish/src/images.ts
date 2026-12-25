import { createHash } from "node:crypto";

import {
  ASSET_MAP_PATH,
  PLUGINS_PATH,
  dropVariants,
  imageSettingsFrom,
  isHtmlPath,
  localImagePaths,
  optimizeImages,
  parseAssetMap,
  publicUrl,
  qualityFor,
  sourceFormatOf,
  variantKey,
  variantsIn,
  type AssetMap,
  type ImageInfo,
  type ImageSettings,
  type VariantRef
} from "@flagstage/plugins";
import type { OpenSource } from "@flagstage/storage";

/** Reads and writes pixels. Sharp is the one implementation. */
export interface ImageEncoder {
  /** Pixel size and content type, with any EXIF rotation applied, or null when the bytes are not an image. */
  probe(body: Uint8Array): Promise<{ width: number; height: number; contentType: string } | null>;
  /** Make each variant from one source. A variant that cannot be made is left out. */
  encode(body: Uint8Array, variants: readonly VariantRef[]): Promise<Map<string, Uint8Array>>;
}

type SharpPipeline = {
  rotate(): SharpPipeline;
  clone(): SharpPipeline;
  resize(options: { width: number; withoutEnlargement: boolean }): SharpPipeline;
  avif(options: { quality: number; effort: number }): SharpPipeline;
  webp(options: { quality: number }): SharpPipeline;
  jpeg(options: { quality: number; mozjpeg: boolean }): SharpPipeline;
  png(options: { compressionLevel: number }): SharpPipeline;
  toBuffer(): Promise<Buffer>;
  metadata(): Promise<{
    width?: number;
    height?: number;
    format?: string;
    orientation?: number;
    pages?: number;
  }>;
};

type SharpModule = {
  (input: Uint8Array, options?: Record<string, unknown>): SharpPipeline;
  cache(options: boolean): void;
};

const CONTENT_TYPES: Record<string, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
  svg: "image/svg+xml"
};

/** A source over this many pixels is refused rather than decoded into memory. */
const MAX_INPUT_PIXELS = 268_402_689;

/**
 * How many sources are read and encoded at once across all pages. A gallery
 * page can name hundreds of new images, and each holds its bytes while queued.
 */
const ENCODE_CONCURRENCY = 4;

/**
 * Sharp, or null when it cannot be loaded on this machine. Without it a
 * publish still adds sizes and loading, but names no file it cannot make.
 */
export async function sharpEncoder(): Promise<ImageEncoder | null> {
  let sharp: SharpModule;
  try {
    const loaded = (await import("sharp")) as unknown as { default?: SharpModule };
    sharp = (loaded.default ?? loaded) as SharpModule;
    sharp.cache(false);
  } catch {
    return null;
  }
  const open = (body: Uint8Array) =>
    sharp(body, { failOn: "none", limitInputPixels: MAX_INPUT_PIXELS });
  return {
    async probe(body) {
      try {
        const meta = await open(body).metadata();
        if (!meta.width || !meta.height) return null;
        const turned = (meta.orientation ?? 1) >= 5;
        return {
          width: turned ? meta.height : meta.width,
          height: turned ? meta.width : meta.height,
          contentType: CONTENT_TYPES[meta.format ?? ""] ?? "application/octet-stream"
        };
      } catch {
        return null;
      }
    },
    async encode(body, variants) {
      const out = new Map<string, Uint8Array>();
      let base: SharpPipeline;
      try {
        // A copy would keep only the first frame, and a browser picks the copy over the original.
        if (((await open(body).metadata()).pages ?? 1) > 1) return out;
        base = open(body).rotate();
      } catch {
        return out;
      }
      for (const variant of variants) {
        try {
          const resized = base.clone().resize({ width: variant.width, withoutEnlargement: true });
          const quality = qualityFor(variant.format, variant.quality);
          const encoded =
            variant.format === "avif"
              ? resized.avif({ quality, effort: 2 })
              : variant.format === "webp"
                ? resized.webp({ quality })
                : variant.format === "jpeg"
                  ? resized.jpeg({ quality, mozjpeg: true })
                  : resized.png({ compressionLevel: 9 });
          out.set(variantKey(variant), await encoded.toBuffer());
        } catch {
          continue;
        }
      }
      return out;
    }
  };
}

const RASTER = /\.(?:jpe?g|png|webp)$/i;

/** The images of a snapshot's source, by path, and their bytes. */
export type ImageSource = {
  /** sha256 of a source file, or undefined when the source has no such file. */
  sha(path: string): Promise<string | undefined>;
  /** Every raster image in the source with its sha256. */
  images(): Promise<Map<string, string>>;
  read(path: string): Promise<Uint8Array | null>;
};

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

export function imageSourceOf(open: OpenSource): ImageSource {
  const hashes = new Map<string, string>();
  let all: Promise<Map<string, string>> | null = null;
  const hashOf = async (path: string): Promise<string | undefined> => {
    const known = hashes.get(path);
    if (known) return known;
    const ref = open.refs.get(path);
    if (!ref) return undefined;
    const hash = ref.hash ?? sha256((await open.get(path))?.body ?? new Uint8Array());
    hashes.set(path, hash);
    return hash;
  };
  return {
    sha: hashOf,
    images() {
      all ??= (async () => {
        const out = new Map<string, string>();
        for (const path of open.refs.keys()) {
          if (!RASTER.test(path)) continue;
          const hash = await hashOf(path);
          if (hash) out.set(path, hash);
        }
        return out;
      })();
      return all;
    },
    async read(path) {
      // The optional image codec requires a complete input. Leave large originals intact.
      if ((open.refs.get(path)?.size ?? 0) > 5 * 1024 * 1024) return null;
      return (await open.get(path))?.body ?? null;
    }
  };
}

export type ImageStageOptions = {
  /**
   * Null when the site turned images off. Pages are then not rewritten, but
   * the sized copies they already name, such as those an import wrote into
   * the source, are still kept or made, so no page names a missing file.
   */
  settings: ImageSettings | null;
  assets: AssetMap;
  source: ImageSource;
  encoder: ImageEncoder | null;
  /** Variants an earlier publish stored, by output key, with their hash. They are not made again. */
  known: ReadonlyMap<string, string>;
  /** Store a variant's bytes and return its sha256. Called once per file made. */
  write(key: string, body: Uint8Array): Promise<string>;
};

export type ImageStageStats = {
  pages: number;
  rewritten: number;
  made: number;
  reused: number;
  /** Variants a page names that could not be made, by output key. */
  missing: string[];
};

/**
 * The image step of a publish: sized copies in modern formats for the
 * images pages name, and the markup that names them.
 *
 * Feed it each HTML page. It rewrites the page with {@link optimizeImages},
 * reads the variant names in the result, and makes any that no earlier
 * publish stored. A file is made once for its bytes and settings: the name
 * carries the source's hash, so the same image used on a thousand pages, or
 * stored at two paths, is one set of files, and a later publish finds them
 * by name and makes only what is new. Pages are processed one at a time and
 * are not kept, so memory follows the number of distinct files and not the
 * size of the site. It is safe to call {@link ImageStage.page} concurrently.
 */
export class ImageStage {
  private readonly probed = new Map<string, Promise<ImageInfo | null>>();
  private readonly made = new Map<string, Promise<string | null>>();
  private readonly unusable = new Set<string>();
  private readonly used = new Map<string, string>();
  private byPrefix: Promise<Map<string, string>> | null = null;
  private readonly counters = { pages: 0, rewritten: 0, made: 0, reused: 0 };
  private readonly absent = new Set<string>();
  private encoding = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly options: ImageStageOptions) {}

  /** Output keys of every variant the pages seen so far name, with their hash. */
  variants(): Record<string, string> {
    return Object.fromEntries([...this.used.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  stats(): ImageStageStats {
    return { ...this.counters, missing: [...this.absent].sort() };
  }

  async page(path: string, html: string): Promise<string> {
    if (!isHtmlPath(path) || !/<img\b/i.test(html)) return html;
    this.counters.pages += 1;
    const { settings } = this.options;
    let out = html;
    if (settings) {
      const url = publicUrl(path);
      const found = new Map<string, ImageInfo>();
      for (const stored of localImagePaths(html, url, this.options.assets)) {
        const info = await this.infoFor(stored);
        if (info) found.set(stored, info);
      }
      const skipped = new Set<string>();
      out = this.rewrite(html, settings, url, found, skipped);
      for (;;) {
        const failed = await this.ensure(variantsIn(out));
        const before = skipped.size;
        for (const ref of failed) skipped.add(ref.sha16);
        if (skipped.size === before) break;
        out = this.rewrite(html, settings, url, found, skipped);
      }
    } else {
      await this.ensure(variantsIn(out));
    }
    const absent = new Set<string>();
    for (const ref of variantsIn(out).values()) {
      const key = variantKey(ref);
      if (!this.used.has(key)) absent.add(key);
    }
    for (const key of absent) this.absent.add(key);
    out = dropVariants(out, absent);
    if (out !== html) this.counters.rewritten += 1;
    return out;
  }

  private rewrite(
    html: string,
    settings: ImageSettings,
    pageUrl: string,
    found: ReadonlyMap<string, ImageInfo>,
    skipped: ReadonlySet<string>
  ): string {
    return optimizeImages(html, {
      settings,
      pageUrl,
      assets: this.options.assets,
      variants: this.options.encoder !== null,
      lookup: (path) => {
        const info = found.get(path);
        return info && skipped.has(info.sha256.slice(0, 16)) ? { ...info, resizable: false } : info;
      }
    });
  }

  /** What is known about a stored image: its bytes' hash from the source, and its size. */
  private async infoFor(sitePath: string): Promise<ImageInfo | null> {
    const key = sitePath.replace(/^\//, "");
    const mapped = this.options.assets.files[sitePath];
    // A <source> can name a video. Reading one whole to learn it is not an image costs too much.
    if (!sourceFormatOf(key, mapped?.contentType)) return null;
    const sha = await this.options.source.sha(key);
    if (!sha) return null;
    if (mapped && mapped.sha256 === sha && mapped.width && mapped.height) {
      return {
        sha256: sha,
        width: mapped.width,
        height: mapped.height,
        contentType: mapped.contentType
      };
    }
    let probed = this.probed.get(sha);
    if (!probed) {
      probed = (async () => {
        const type = sourceFormatOf(key);
        const fallback: ImageInfo = {
          sha256: sha,
          ...(type ? { contentType: `image/${type}` } : {})
        };
        if (!this.options.encoder) return fallback;
        const body = await this.options.source.read(key);
        const size = body ? await this.options.encoder.probe(body) : null;
        return size ? { sha256: sha, ...size } : fallback;
      })();
      this.probed.set(sha, probed);
    }
    return probed;
  }

  private async paths(): Promise<Map<string, string>> {
    this.byPrefix ??= (async () => {
      const out = new Map<string, string>();
      for (const [path, hash] of await this.options.source.images()) {
        const prefix = hash.slice(0, 16);
        if (!out.has(prefix)) out.set(prefix, path);
      }
      return out;
    })();
    return this.byPrefix;
  }

  /** Make the variants a page names. Returns the ones that could not be made. */
  private async ensure(refs: ReadonlyMap<string, VariantRef>): Promise<VariantRef[]> {
    const groups = new Map<string, VariantRef[]>();
    const waiting: Array<{ ref: VariantRef; done: Promise<string | null> }> = [];
    for (const [key, ref] of refs) {
      const known = this.options.known.get(key);
      if (known) {
        if (!this.used.has(key)) this.counters.reused += 1;
        this.used.set(key, known);
        continue;
      }
      const pending = this.made.get(key);
      if (pending) {
        waiting.push({ ref, done: pending });
        continue;
      }
      const list = groups.get(ref.sha16) ?? [];
      list.push(ref);
      groups.set(ref.sha16, list);
    }
    for (const [sha16, list] of groups) {
      const job = this.makeGroup(sha16, list);
      for (const ref of list) {
        const done = job.then((made) => made.get(variantKey(ref)) ?? null);
        this.made.set(variantKey(ref), done);
        waiting.push({ ref, done });
      }
    }
    const failed: VariantRef[] = [];
    await Promise.all(
      waiting.map(async ({ ref, done }) => {
        const hash = await done;
        if (hash) this.used.set(variantKey(ref), hash);
        else failed.push(ref);
      })
    );
    return failed;
  }

  private async makeGroup(
    sha16: string,
    list: readonly VariantRef[]
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const { encoder, source } = this.options;
    if (!encoder) return out;
    const path = (await this.paths()).get(sha16);
    if (!path) return out;
    await this.slot();
    try {
      const body = await source.read(path);
      if (!body) return out;
      const encoded = await encoder.encode(body, list);
      for (const [key, bytes] of encoded) {
        out.set(key, await this.options.write(key, bytes));
        this.counters.made += 1;
      }
      return out;
    } finally {
      this.release();
    }
  }

  /** Wait for one of {@link ENCODE_CONCURRENCY} places to read and encode a source. */
  private async slot(): Promise<void> {
    if (this.encoding < ENCODE_CONCURRENCY) {
      this.encoding += 1;
      return;
    }
    await new Promise<void>((resolve) => this.queue.push(resolve));
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.encoding -= 1;
  }
}

export async function openImageStage(input: {
  open: OpenSource;
  known: ReadonlyMap<string, string>;
  write(key: string, body: Uint8Array): Promise<string>;
  /** Defaults to Sharp. Pass null to run without one. */
  encoder?: ImageEncoder | null;
}): Promise<ImageStage> {
  const read = async (path: string) => {
    const object = await input.open.get(path);
    return object ? new TextDecoder().decode(object.body) : null;
  };
  const settings = imageSettingsFrom(
    input.open.refs.has(PLUGINS_PATH) ? await read(PLUGINS_PATH) : null
  );
  const assets = parseAssetMap(
    input.open.refs.has(ASSET_MAP_PATH) ? await read(ASSET_MAP_PATH) : null
  );
  const encoder = input.encoder === undefined ? await sharpEncoder() : input.encoder;
  return new ImageStage({
    settings,
    assets,
    source: imageSourceOf(input.open),
    encoder,
    known: input.known,
    write: input.write
  });
}

/** The variants among a manifest's files, by key. */
export function variantsOf(files: Readonly<Record<string, string>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, hash] of Object.entries(files)) {
    if (key.startsWith("assets/img/")) out.set(key, hash);
  }
  return out;
}
