import { createHash } from "node:crypto";
import { imageSize } from "./image-size";
import {
  collect as collectBytes,
  verifiedChunks,
  streamOf,
  openStream,
  writeStream,
  type BlobStore
} from "@flagstage/storage";

import { addRendering, emptyRenderTally, readRenderTally, type RenderTally } from "./render-report";
import type { CapturedFile, ImportResult, PageRendering, SkippedPage } from "./types";

const TEXT = new TextDecoder();

export type CrawlProgress = {
  version: 1;
  origin: string;
  pages: string[];
  assets: string[];
  skipped: SkippedPage[];
  missingAssets: string[];
  cssBackgrounds: string[];
  /** How pages were read, when a browser rendered them. Bounded, so the frequent rewrites stay small. */
  render?: RenderTally;
};

export function normalizeCapturePrefix(prefix: string): string {
  const trimmed = prefix.replace(/^\/+/, "");
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

export function progressKey(prefix: string): string {
  return `${normalizeCapturePrefix(prefix)}progress.json`;
}

export function captureFileKey(prefix: string, path: string): string {
  return `${normalizeCapturePrefix(prefix)}files/${path}`;
}

/**
 * A page as the site served it. The rewrite step reads it and writes the
 * rewritten page under `captureFileKey`, so a run that resumes after the
 * rewrite step began rewrites from the original, not from its own output.
 */
export function rawPageKey(prefix: string, path: string): string {
  return `${normalizeCapturePrefix(prefix)}raw/${path}`;
}

export function emptyProgress(origin: string): CrawlProgress {
  return {
    version: 1,
    origin,
    pages: [],
    assets: [],
    skipped: [],
    missingAssets: [],
    cssBackgrounds: []
  };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function skippedList(value: unknown): SkippedPage[] {
  if (!Array.isArray(value)) return [];
  const skipped: SkippedPage[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const path = (item as { path?: unknown }).path;
    const reason = (item as { reason?: unknown }).reason;
    if (typeof path === "string" && path && typeof reason === "string") {
      skipped.push({ path, reason });
    }
  }
  return skipped;
}

type ProgressDelta = Partial<Omit<CrawlProgress, "version" | "origin">>;

const SEGMENT_DIR = "progress/";
const SEGMENT_FILE = /(\d+)\.json$/;

/**
 * Progress is a base `progress.json` (written by earlier versions, and read
 * for them) plus numbered segment files, each holding only what was finished
 * since the one before. Writing a segment costs what changed, where rewriting
 * one file would cost everything finished so far each time.
 */
export function progressSegmentKey(prefix: string, sequence: number): string {
  return `${normalizeCapturePrefix(prefix)}${SEGMENT_DIR}${String(sequence).padStart(8, "0")}.json`;
}

function parseProgress(
  object: { body: Uint8Array } | null,
  origin: string
): (ProgressDelta & { origin: string }) | undefined {
  if (!object) return undefined;
  try {
    const parsed = JSON.parse(TEXT.decode(object.body)) as Partial<CrawlProgress>;
    if (parsed.version !== 1 || parsed.origin !== origin) return undefined;
    return {
      origin,
      pages: stringList(parsed.pages),
      assets: stringList(parsed.assets),
      skipped: skippedList(parsed.skipped),
      missingAssets: stringList(parsed.missingAssets),
      cssBackgrounds: stringList(parsed.cssBackgrounds),
      ...(parsed.render ? { render: readRenderTally(parsed.render) } : {})
    };
  } catch {
    return undefined;
  }
}

/**
 * A skip that another attempt would not change: the site answered that the
 * page is not there or not for us. Anything else (a server error, a timeout,
 * no response, a request to slow down) may be gone on the next attempt.
 */
export function isPermanentSkip(reason: string): boolean {
  const status = /^HTTP (\d{3})$/.exec(reason)?.[1];
  if (!status) return false;
  const code = Number(status);
  return code >= 400 && code < 500 && code !== 408 && code !== 429;
}

type Collected = {
  pages: Set<string>;
  assets: Set<string>;
  missing: Set<string>;
  css: Set<string>;
  skipped: Map<string, SkippedPage>;
  render?: RenderTally;
};

function collect(into: Collected, delta: ProgressDelta) {
  for (const path of delta.pages ?? []) into.pages.add(path);
  for (const path of delta.assets ?? []) into.assets.add(path);
  for (const path of delta.missingAssets ?? []) into.missing.add(path);
  for (const path of delta.cssBackgrounds ?? []) into.css.add(path);
  for (const item of delta.skipped ?? []) {
    into.skipped.delete(item.path);
    into.skipped.set(item.path, item);
  }
  if (delta.render) into.render = delta.render;
}

/**
 * What a resumed crawl treats as finished. A path that was fetched since it
 * failed is not missing or skipped. A page skipped for a reason that may have
 * passed is dropped, with the missing-file entry that skip made, so the crawl
 * fetches it again.
 */
function settle(origin: string, collected: Collected): CrawlProgress {
  const done = (path: string) => collected.pages.has(path) || collected.assets.has(path);
  const skipped: SkippedPage[] = [];
  for (const item of collected.skipped.values()) {
    if (done(item.path)) continue;
    if (isPermanentSkip(item.reason)) skipped.push(item);
    else collected.missing.delete(item.path);
  }
  return {
    version: 1,
    origin,
    pages: [...collected.pages],
    assets: [...collected.assets],
    skipped,
    missingAssets: [...collected.missing].filter((path) => !done(path)),
    cssBackgrounds: [...collected.css].filter((path) => !done(path)),
    ...(collected.render ? { render: collected.render } : {})
  };
}

async function readProgress(
  store: BlobStore,
  prefix: string,
  origin: string
): Promise<{ progress: CrawlProgress; nextSequence: number }> {
  const collected: Collected = {
    pages: new Set(),
    assets: new Set(),
    missing: new Set(),
    css: new Set(),
    skipped: new Map()
  };
  const base = parseProgress(await store.get(progressKey(prefix)), origin);
  if (base) collect(collected, base);
  let listed: Array<{ key: string; size: number }> = [];
  try {
    listed = await store.list(`${normalizeCapturePrefix(prefix)}${SEGMENT_DIR}`);
  } catch {
    listed = [];
  }
  const segments = listed
    .map((item) => ({ key: item.key, sequence: Number(SEGMENT_FILE.exec(item.key)?.[1]) }))
    .filter((item) => Number.isInteger(item.sequence))
    .sort((left, right) => left.sequence - right.sequence);
  const read = await mapLimited(segments, async (item) =>
    parseProgress(await store.get(item.key), origin)
  );
  for (const delta of read) if (delta) collect(collected, delta);
  const last = segments.at(-1);
  return { progress: settle(origin, collected), nextSequence: last ? last.sequence + 1 : 0 };
}

export async function loadProgress(
  store: BlobStore,
  prefix: string,
  origin: string
): Promise<CrawlProgress> {
  return (await readProgress(store, prefix, origin)).progress;
}

export async function saveProgress(
  store: BlobStore,
  prefix: string,
  progress: CrawlProgress
): Promise<void> {
  await store.put(
    progressKey(prefix),
    new TextEncoder().encode(JSON.stringify(progress)),
    "application/json"
  );
}

/**
 * What a crawl has finished, kept in memory and written to the store in
 * segments of `batch` changes. `missing` and `cssBackground` keep their lists
 * free of repeats with a set, so recording one costs the same however long the
 * crawl has been going.
 */
export class ProgressJournal {
  readonly progress: CrawlProgress;
  private readonly missingSeen: Set<string>;
  private readonly cssSeen: Set<string>;
  private pending: Required<Omit<ProgressDelta, "render">> = {
    pages: [],
    assets: [],
    skipped: [],
    missingAssets: [],
    cssBackgrounds: []
  };
  private renderUnsaved = false;
  private unsaved = 0;
  private sequence: number;
  private writing: Promise<void> = Promise.resolve();

  private constructor(
    private readonly store: BlobStore,
    private readonly prefix: string,
    loaded: { progress: CrawlProgress; nextSequence: number },
    private readonly batch: number
  ) {
    this.progress = loaded.progress;
    this.sequence = loaded.nextSequence;
    this.missingSeen = new Set(loaded.progress.missingAssets);
    this.cssSeen = new Set(loaded.progress.cssBackgrounds);
  }

  static async open(
    store: BlobStore,
    prefix: string,
    origin: string,
    batch = 25
  ): Promise<ProgressJournal> {
    return new ProgressJournal(store, prefix, await readProgress(store, prefix, origin), batch);
  }

  page(path: string): Promise<void> {
    this.progress.pages.push(path);
    this.pending.pages.push(path);
    return this.changed();
  }

  asset(path: string): Promise<void> {
    this.forget(path);
    this.progress.assets.push(path);
    this.pending.assets.push(path);
    return this.changed();
  }

  /**
   * Adds how one page was read. The tally is bounded, so each segment that
   * follows a change carries all of it and the latest one is the answer.
   */
  rendering(path: string, rendering: PageRendering): void {
    addRendering((this.progress.render ??= emptyRenderTally()), path, rendering);
    this.renderUnsaved = true;
  }

  /** A file that failed on an earlier attempt and was fetched this time is no longer missing. */
  private forget(path: string): void {
    for (const [seen, list] of [
      [this.missingSeen, this.progress.missingAssets],
      [this.cssSeen, this.progress.cssBackgrounds]
    ] as const) {
      if (!seen.delete(path)) continue;
      list.splice(list.indexOf(path), 1);
    }
  }

  skip(item: SkippedPage): Promise<void> {
    this.progress.skipped.push(item);
    this.pending.skipped.push(item);
    return this.changed();
  }

  missing(path: string): Promise<void> {
    if (this.missingSeen.has(path)) return Promise.resolve();
    this.missingSeen.add(path);
    this.progress.missingAssets.push(path);
    this.pending.missingAssets.push(path);
    return this.changed();
  }

  cssBackground(path: string): Promise<void> {
    if (this.cssSeen.has(path)) return Promise.resolve();
    this.cssSeen.add(path);
    this.progress.cssBackgrounds.push(path);
    this.pending.cssBackgrounds.push(path);
    return this.changed();
  }

  /** Counts one finished file. Waits for the store only when a segment is due. */
  private changed(): Promise<void> {
    this.unsaved += 1;
    return this.unsaved >= this.batch ? this.flush() : Promise.resolve();
  }

  /** Writes what is not saved yet and waits for every earlier write. */
  flush(): Promise<void> {
    this.unsaved = 0;
    const delta = this.pending;
    const empty = !this.renderUnsaved && Object.values(delta).every((list) => list.length === 0);
    if (!empty) {
      const render = this.renderUnsaved ? structuredClone(this.progress.render) : undefined;
      this.renderUnsaved = false;
      this.pending = {
        pages: [],
        assets: [],
        skipped: [],
        missingAssets: [],
        cssBackgrounds: []
      };
      const key = progressSegmentKey(this.prefix, this.sequence);
      this.sequence += 1;
      const body = new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          origin: this.progress.origin,
          ...delta,
          ...(render ? { render } : {})
        })
      );
      this.writing = this.writing.then(() => this.store.put(key, body, "application/json"));
    }
    return this.writing;
  }
}

/** Hash a transfer in flight. Keep only a bounded image header for dimensions. */
export async function describeTransfer(
  key: string,
  body: AsyncIterable<Uint8Array>,
  destination?: { store: BlobStore; contentType: string }
) {
  const hash = createHash("sha256");
  const head = Buffer.allocUnsafe(128 * 1024);
  let size = 0;
  async function* chunks() {
    for await (const chunk of body) {
      hash.update(chunk);
      if (size < head.length) head.set(chunk.subarray(0, head.length - size), size);
      size += chunk.length;
      yield chunk;
    }
  }
  if (destination) await writeStream(destination.store, key, chunks(), destination.contentType);
  else
    for await (const _chunk of chunks()) {
      /* hash only */
    }
  return { key, hash: hash.digest("hex"), size, ...imageSize(head.subarray(0, size)) };
}

// The request resolver maps extensionless routes to index.html, including downloads.
export function isDownload(file: CapturedFile) {
  return /\.html?$/i.test(file.path) && !file.contentType.toLowerCase().includes("html");
}

// Large stylesheets use cssParts instead of the in-memory text editor.
export const REWRITE_LIMIT = 5 * 1024 * 1024;
export function needsRewrite(path: string, size = 0) {
  if (size >= REWRITE_LIMIT) return false;
  return /\.(?:html?|css|xml|rss|atom|json|txt|webmanifest)$/i.test(path);
}

// Keep a bounded sample for cross-page analysis. Remaining pages and
// editable assets are opened one at a time by the later rewrite passes.
export const ANALYSIS_BYTES = 24 * 1024 * 1024;
export async function hydrateCaptured(
  store: BlobStore,
  result: ImportResult
): Promise<ImportResult> {
  const prefix = result.capturePrefix;
  if (!prefix) return result;
  let remaining = ANALYSIS_BYTES;
  const load = async (file: CapturedFile, asset: boolean): Promise<CapturedFile> => {
    if (file.stored) return file;
    const key = captureFileKey(prefix, file.path);
    const inline = file.body.byteLength > 0;
    const object = inline ? streamOf(file.body, file.contentType) : await openStream(store, key);
    if (!object) throw new Error(`Imported file is missing from storage (${file.path}).`);
    const contentType = object.contentType || file.contentType;
    const editable =
      !asset || (!isDownload({ ...file, contentType }) && needsRewrite(file.path, object.size));
    if (editable && object.size >= 0 && object.size <= remaining) {
      const body = inline ? file.body : await collectBytes(object.body, remaining);
      remaining -= body.byteLength;
      return { ...file, contentType, body };
    }
    const stored = await describeTransfer(
      key,
      object.body,
      inline ? { store, contentType } : undefined
    );
    return { ...file, contentType, body: new Uint8Array(), stored };
  };
  const pages: CapturedFile[] = [];
  const assets: CapturedFile[] = [];
  for (const file of result.pages) pages.push(await load(file, false));
  for (const file of result.assets) assets.push(await load(file, true));
  return { ...result, pages, assets };
}

export async function readCapturedText(
  store: BlobStore,
  file: CapturedFile
): Promise<CapturedFile> {
  if (!file.stored) return file;
  const { stored, ...rest } = file;
  return { ...rest, body: await collectBytes(verifiedChunks(store, stored), 32 * 1024 * 1024) };
}

export async function stageText(
  destination: { store: BlobStore; prefix: string },
  file: CapturedFile
): Promise<CapturedFile> {
  const { body, contentType } = file;
  const key = captureFileKey(destination.prefix, file.path);
  const stored = await describeTransfer(key, streamOf(body, contentType).body, {
    store: destination.store,
    contentType
  });
  return { ...file, stored, body: new Uint8Array() };
}

export async function deleteCapture(store: BlobStore, prefix: string | undefined): Promise<void> {
  if (!prefix) return;
  let listed: Array<{ key: string; size: number }> = [];
  try {
    listed = await store.list(normalizeCapturePrefix(prefix));
  } catch {
    return;
  }
  await mapLimited(listed, async (item) => {
    try {
      await store.delete(item.key);
    } catch {
      // A leftover capture object can be removed later.
    }
  });
}

async function mapLimited<T, U>(items: readonly T[], fn: (item: T) => Promise<U>): Promise<U[]> {
  const out: U[] = new Array(items.length);
  let next = 0;
  const workers = Math.min(8, items.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        const item = items[index];
        if (item === undefined) continue;
        out[index] = await fn(item);
      }
    })
  );
  return out;
}
