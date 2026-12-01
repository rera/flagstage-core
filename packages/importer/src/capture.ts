import type { BlobStore } from "@flagstage/storage";

import type { CapturedFile, ImportResult, SkippedPage } from "./types";

const TEXT = new TextDecoder();

export type CrawlProgress = {
  version: 1;
  origin: string;
  pages: string[];
  assets: string[];
  skipped: SkippedPage[];
  missingAssets: string[];
  cssBackgrounds: string[];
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
      cssBackgrounds: stringList(parsed.cssBackgrounds)
    };
  } catch {
    return undefined;
  }
}

function merge(into: CrawlProgress, delta: ProgressDelta) {
  const lists = ["pages", "assets", "missingAssets", "cssBackgrounds"] as const;
  for (const name of lists) {
    const seen = new Set(into[name]);
    for (const path of delta[name] ?? []) {
      if (seen.has(path)) continue;
      seen.add(path);
      into[name].push(path);
    }
  }
  into.skipped.push(...(delta.skipped ?? []));
}

async function readProgress(
  store: BlobStore,
  prefix: string,
  origin: string
): Promise<{ progress: CrawlProgress; nextSequence: number }> {
  const progress = emptyProgress(origin);
  const base = parseProgress(await store.get(progressKey(prefix)), origin);
  if (base) merge(progress, base);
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
  for (const delta of read) if (delta) merge(progress, delta);
  const last = segments.at(-1);
  return { progress, nextSequence: last ? last.sequence + 1 : 0 };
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
  private pending: Required<ProgressDelta> = {
    pages: [],
    assets: [],
    skipped: [],
    missingAssets: [],
    cssBackgrounds: []
  };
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
    this.progress.assets.push(path);
    this.pending.assets.push(path);
    return this.changed();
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
    const empty = Object.values(delta).every((list) => list.length === 0);
    if (!empty) {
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
        JSON.stringify({ version: 1, origin: this.progress.origin, ...delta })
      );
      this.writing = this.writing.then(() => this.store.put(key, body, "application/json"));
    }
    return this.writing;
  }
}

/** Read streamed page and asset bytes back onto the result for extraction and storage. */
export async function hydrateCaptured(
  store: BlobStore,
  result: ImportResult
): Promise<ImportResult> {
  if (!result.capturePrefix) return result;
  const prefix = result.capturePrefix;
  const load = async (file: CapturedFile): Promise<CapturedFile> => {
    if (file.body.byteLength > 0) return file;
    const stored = await store.get(captureFileKey(prefix, file.path));
    if (!stored) throw new Error(`Imported file is missing from storage (${file.path}).`);
    return {
      path: file.path,
      body: stored.body,
      contentType: stored.contentType || file.contentType,
      ...(file.source ? { source: file.source } : {})
    };
  };
  return {
    ...result,
    pages: await mapLimited(result.pages, load),
    assets: await mapLimited(result.assets, load)
  };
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
