import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createHash } from "node:crypto";

import { ASSET_MAP_PATH, PLUGINS_PATH, isHtmlPath } from "@flagstage/plugins";
import {
  BASELINE_PATH,
  COVERED_PATH,
  buildIncremental,
  buildSite,
  diffManifests,
  reviewPublish,
  type BuildDiff,
  type BuildIndex,
  type BuildManifest,
  type PublishChecks
} from "@flagstage/sitebuild";
import { openEmbedStage, type EmbedStage } from "./embeds";
import { openImageStage, variantsOf, type ImageStage } from "./images";
import { ensurePlugins } from "./plugins";
import {
  blobKey,
  blobPrefix,
  buildIndexKey,
  ensureSourceLayout,
  manifestKey,
  mapLimit,
  openSource,
  outputObjectKey,
  readOutputManifest,
  readSourceManifest,
  sourceFromManifest,
  type BlobStore,
  type OpenSource,
  type OutputManifest,
  type SourceManifest
} from "@flagstage/storage";

export { ensureSourceLayout };

const encoder = new TextEncoder();

/** How many snapshot objects a publish reads from storage at once. */
export const SNAPSHOT_DOWNLOAD_CONCURRENCY = 8;

export async function readManifest(
  store: BlobStore,
  storagePrefix: string
): Promise<BuildManifest | null> {
  const manifest = await readOutputManifest(store, storagePrefix);
  return manifest ? { files: manifest.files } : null;
}

/**
 * Build the snapshot's source into public files and store what is new.
 *
 * Output bytes live in the site's blob pool, keyed by hash. A page that needs
 * no stitching has the same bytes as its source, so it is already stored. A
 * built file is uploaded only when no snapshot the build was compared with
 * (the source, the previous output, or this snapshot's earlier build) lists
 * its hash. Nothing is copied or deleted: the output manifest names the files
 * and the previous snapshot is untouched, so a rollback needs no storage work.
 *
 * When the previous snapshot left a build index and both sources have
 * manifests, only what the source changes reach is read and rebuilt: the
 * changed pages, the pages that name a changed fragment, and the listings
 * and other files plugins generate.
 * Otherwise the whole source is read, and the index it leaves lets the next
 * build be incremental.
 *
 * Running this again is safe.
 */
export async function materializeOutput(input: {
  store: BlobStore;
  siteId: string;
  storagePrefix: string;
  /** Snapshot whose output manifest the new build is diffed against. */
  previousStoragePrefix?: string | null;
}): Promise<{ manifest: BuildManifest; diff: BuildDiff; incremental: boolean }> {
  await ensurePlugins();
  const storagePrefix = normalize(input.storagePrefix);
  const pool = blobPrefix(input.siteId);
  const previousPrefix = input.previousStoragePrefix
    ? normalize(input.previousStoragePrefix)
    : null;
  const previous = previousPrefix ? await readOutputManifest(input.store, previousPrefix) : null;
  const sourceManifest = await readSourceManifest(input.store, storagePrefix);

  const stored = new Set<string>();
  const variants = new Map<string, string>();
  if (sourceManifest?.blobs === pool) {
    for (const entry of Object.values(sourceManifest.files)) stored.add(entry.hash);
  }
  for (const known of [previous, await readOutputManifest(input.store, storagePrefix)]) {
    if (known?.blobs !== pool) continue;
    for (const hash of Object.values(known.files)) stored.add(hash);
    for (const [key, hash] of variantsOf(known.files)) variants.set(key, hash);
  }
  const writeVariant = async (_key: string, body: Uint8Array): Promise<string> => {
    const hash = sha256(body);
    if (!stored.has(hash)) {
      stored.add(hash);
      await input.store.put(blobKey(pool, hash), body, "application/octet-stream");
    }
    return hash;
  };
  const pageStage = async (
    open: OpenSource,
    pages?: Record<string, string[]>
  ): Promise<PageStage | null> => {
    const images = await openImageStage({ open, known: variants, write: writeVariant });
    const embeds = await openEmbedStage({
      open,
      store: input.store,
      siteId: input.siteId,
      stored,
      write: writeVariant,
      ...(pages ? { pages } : {}),
      log: (line) => console.warn(`[embeds] site ${input.siteId} ${line}`)
    });
    return images || embeds ? new PageStage(images, embeds) : null;
  };

  const next = await incrementalBuild({
    store: input.store,
    siteId: input.siteId,
    pool,
    previous,
    previousPrefix,
    source: sourceManifest
  });
  let embedPages: Record<string, string[]> | undefined;
  if (next && previous && sourceManifest) {
    const stage = await pageStage(
      sourceFromManifest(input.store, sourceManifest),
      next.embedPages ?? {}
    );
    if (stage) {
      const files = { ...next.manifest.files };
      await mapLimit(
        [...next.outputs.keys()].filter(isHtmlPath),
        IMAGE_CONCURRENCY,
        async (key) => {
          const body = next.outputs.get(key);
          if (!body) return;
          const html = body.toString("utf8");
          const optimized = await stage.page(key, html);
          if (optimized === html) return;
          const rewritten = Buffer.from(optimized, "utf8");
          next.outputs.set(key, rewritten);
          files[key] = sha256(rewritten);
        }
      );
      // A page nothing changed is not rebuilt, so one that still holds a link
      // for an embed is read again here, as it was published.
      const retry = await stage.retryPages((path) => Object.hasOwn(files, path));
      await mapLimit(
        retry.filter((path) => !next.outputs.has(path)),
        IMAGE_CONCURRENCY,
        async (key) => {
          const object = await input.store.get(blobKey(pool, files[key] as string));
          if (!object) return;
          const html = Buffer.from(object.body).toString("utf8");
          const resolved = await stage.retry(key, html);
          if (resolved === html) return;
          const rewritten = Buffer.from(resolved, "utf8");
          next.outputs.set(key, rewritten);
          files[key] = sha256(rewritten);
        }
      );
      next.manifest = withVariants(files, stage);
      next.diff = diffManifests({ files: previous.files }, next.manifest);
      embedPages = stage.pending();
      await stage.finish();
    }
  }
  if (next) {
    await mapLimit(
      [...next.outputs].filter(([, body]) => !stored.has(sha256(body))),
      SNAPSHOT_DOWNLOAD_CONCURRENCY,
      async ([, body]) => {
        await input.store.put(blobKey(pool, sha256(body)), body, "application/octet-stream");
      }
    );
    await storeBuild(
      input.store,
      storagePrefix,
      pool,
      next.manifest,
      next.index,
      sourceManifest,
      embedPages
    );
    return { manifest: next.manifest, diff: next.diff, incremental: true };
  }

  const root = mkdtempSync(join(tmpdir(), "flagstage-publish-"));
  const sourceDir = join(root, "src");
  const outputDir = join(root, "out");
  try {
    mkdirSync(sourceDir, { recursive: true });
    const source = sourceManifest
      ? sourceFromManifest(input.store, sourceManifest)
      : await openSource(input.store, storagePrefix);
    await downloadOpenSource(source, sourceDir);
    const result = buildSite({
      sourceDir,
      outputDir,
      previous: previous ? { files: previous.files } : undefined,
      plugins: { site: { siteId: input.siteId, appOrigin: process.env.APP_URL } }
    });
    let manifest = result.manifest;
    let diff = result.diff;
    const stage = await pageStage(source);
    if (stage) {
      const files = { ...manifest.files };
      await mapLimit(Object.keys(files).filter(isHtmlPath), IMAGE_CONCURRENCY, async (key) => {
        const file = join(outputDir, key);
        const html = readFileSync(file, "utf8");
        const optimized = await stage.page(key, html);
        if (optimized === html) return;
        const rewritten = Buffer.from(optimized, "utf8");
        writeFileSync(file, rewritten);
        files[key] = sha256(rewritten);
      });
      manifest = withVariants(files, stage);
      diff = previous
        ? diffManifests({ files: previous.files }, manifest)
        : { changed: Object.keys(manifest.files).sort(), removed: [], unchanged: [] };
      embedPages = stage.pending();
      await stage.finish();
    }
    // A full build has read every page, so an empty map is a record that none is left.
    embedPages ??= {};
    const uploads = new Map<string, string>();
    for (const [key, hash] of Object.entries(manifest.files)) {
      if (!stored.has(hash) && !uploads.has(hash)) uploads.set(hash, key);
    }
    await mapLimit([...uploads], SNAPSHOT_DOWNLOAD_CONCURRENCY, async ([hash, key]) => {
      await input.store.put(
        blobKey(pool, hash),
        readFileSync(join(outputDir, key)),
        "application/octet-stream"
      );
    });
    await storeBuild(
      input.store,
      storagePrefix,
      pool,
      manifest,
      result.index,
      sourceManifest,
      embedPages
    );
    return { manifest, diff, incremental: false };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * `built` identifies the output the index describes, and `source` the source
 * it was built from. An index is used only when both still match, so a source
 * rewritten after the build, or an index copied from another build, is not
 * trusted.
 */
type StoredIndex = {
  built: string;
  source: string | null;
  index: BuildIndex;
  /**
   * The pages of this build that still hold an embed link, so the next build
   * from it can finish them. A build that read every page records it even when
   * no page does. An index without it did not record what was left.
   */
  embedPages?: Record<string, string[]>;
};

/** How many pages the image step works on at once. Sharp runs its own threads under each. */
const IMAGE_CONCURRENCY = 4;

/**
 * What each built page goes through after the build: sized images, then
 * embeds. Both rewrite the page and name files the build did not make.
 */
class PageStage {
  constructor(
    private readonly images: ImageStage | null,
    private readonly embeds: EmbedStage | null
  ) {}

  async page(path: string, html: string): Promise<string> {
    const sized = this.images ? await this.images.page(path, html) : html;
    return this.embeds ? this.embeds.page(path, sized) : sized;
  }

  /** Pages from an earlier build that still hold a link worth resolving again. */
  async retryPages(exists: (path: string) => boolean): Promise<string[]> {
    return this.embeds ? this.embeds.retryPages(exists) : [];
  }

  /** A page already published goes through the embed step only: its images are done. */
  async retry(path: string, html: string): Promise<string> {
    return this.embeds ? this.embeds.page(path, html, { retry: true }) : html;
  }

  /** The pages that hold an embed link after this build. */
  pending(): Record<string, string[]> | undefined {
    return this.embeds?.pendingPages();
  }

  variants(): Record<string, string> {
    return { ...this.images?.variants(), ...this.embeds?.variants() };
  }

  async finish(): Promise<void> {
    await this.embeds?.finish();
  }
}

/** The page hashes with the files the pages name, in key order. */
function withVariants(files: Record<string, string>, stage: PageStage): BuildManifest {
  const all = { ...files, ...stage.variants() };
  return {
    files: Object.fromEntries(
      Object.keys(all)
        .sort()
        .map((key) => [key, all[key] as string])
    )
  };
}

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function fingerprint(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const key of Object.keys(files).sort()) hash.update(`${key}\0${files[key]}\n`);
  return hash.digest("hex");
}

function sourceFingerprint(source: SourceManifest | null): string | null {
  if (!source) return null;
  return fingerprint(Object.fromEntries(Object.entries(source.files).map(([k, v]) => [k, v.hash])));
}

async function storeBuild(
  store: BlobStore,
  storagePrefix: string,
  pool: string,
  manifest: BuildManifest,
  index: BuildIndex,
  source: SourceManifest | null,
  embedPages?: Record<string, string[]>
): Promise<void> {
  const stored: StoredIndex = {
    built: fingerprint(manifest.files),
    source: sourceFingerprint(source),
    index,
    ...(embedPages ? { embedPages } : {})
  };
  await store.put(
    buildIndexKey(storagePrefix),
    encoder.encode(JSON.stringify(stored)),
    "application/json"
  );
  const output: OutputManifest = { files: manifest.files, blobs: pool };
  await store.put(
    manifestKey(storagePrefix),
    encoder.encode(JSON.stringify(output)),
    "application/json"
  );
}

async function readBuildIndex(
  store: BlobStore,
  storagePrefix: string,
  files: Record<string, string>,
  source: SourceManifest
): Promise<{ index: BuildIndex; embedPages?: Record<string, string[]> } | null> {
  const object = await store.get(buildIndexKey(storagePrefix));
  if (!object) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(object.body)) as Partial<StoredIndex>;
    if (parsed.index?.version !== 1 || parsed.built !== fingerprint(files)) return null;
    if (parsed.source !== sourceFingerprint(source)) return null;
    return { index: parsed.index, ...(parsed.embedPages ? { embedPages: parsed.embedPages } : {}) };
  } catch {
    return null;
  }
}

async function incrementalBuild(input: {
  store: BlobStore;
  siteId: string;
  pool: string;
  previous: OutputManifest | null;
  previousPrefix: string | null;
  source: SourceManifest | null;
}) {
  const { previous, previousPrefix, source } = input;
  if (!previous || previous.blobs !== input.pool || !previousPrefix || !source) return null;
  if (source.blobs !== input.pool) return null;
  const previousSource = await readSourceManifest(input.store, previousPrefix);
  if (!previousSource || previousSource.blobs !== input.pool) return null;
  const stored = await readBuildIndex(input.store, previousPrefix, previous.files, previousSource);
  if (!stored) return null;
  const { index } = stored;
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [path, entry] of Object.entries(source.files)) {
    if (previousSource.files[path]?.hash !== entry.hash) changed.push(path);
  }
  for (const path of Object.keys(previousSource.files)) {
    if (!source.files[path]) removed.push(path);
  }
  if (
    [...changed, ...removed].some((path) => path === PLUGINS_PATH || path === ASSET_MAP_PATH) ||
    removed.some(isRasterPath) ||
    changed.some((path) => isRasterPath(path) && previousSource.files[path])
  ) {
    return null;
  }
  const open = sourceFromManifest(input.store, source);
  const built = await buildIncremental({
    previous: { manifest: { files: previous.files }, index },
    changed,
    removed,
    paths: new Set(Object.keys(source.files)),
    read: async (path) => {
      const object = await open.get(path);
      return object ? Buffer.from(object.body) : null;
    },
    plugins: { site: { siteId: input.siteId, appOrigin: process.env.APP_URL } }
  });
  return built && { ...built, embedPages: stored.embedPages };
}

/**
 * Whether the stored build of this snapshot can be published as it is: it was
 * built from the source the snapshot has now, and it is known to have left no
 * embed as a link. Its index must describe the stored output and this source,
 * and its record of the pages that still hold a link must exist and be empty.
 */
async function isFinishedBuild(
  store: BlobStore,
  storagePrefix: string,
  output: OutputManifest
): Promise<boolean> {
  const source = await readSourceManifest(store, storagePrefix);
  if (!source) return false;
  const object = await store.get(buildIndexKey(storagePrefix));
  if (!object) return false;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(object.body)) as Partial<StoredIndex>;
    if (parsed.built !== fingerprint(output.files)) return false;
    if (parsed.source !== sourceFingerprint(source)) return false;
    const pages = parsed.embedPages;
    if (!pages || typeof pages !== "object" || Array.isArray(pages)) return false;
    return Object.values(pages).every((urls) => Array.isArray(urls) && urls.length === 0);
  } catch {
    return false;
  }
}

/**
 * The output manifest of a snapshot, building it first when it has none.
 * Snapshots from before builds keep their files at the prefix root.
 */
export async function ensureOutput(input: {
  store: BlobStore;
  siteId: string;
  storagePrefix: string;
  previousStoragePrefix?: string | null;
}): Promise<OutputManifest> {
  const existing = await readOutputManifest(input.store, input.storagePrefix);
  if (existing) return existing;
  await materializeOutput(input);
  const built = await readOutputManifest(input.store, input.storagePrefix);
  if (!built) throw new Error("The snapshot could not be built.");
  return built;
}

/**
 * Run the publish checks against the trees already stored for a snapshot.
 *
 * The first publish of an import (`import`) reads everything: it compares the
 * whole site with what was crawled. A later publish reads only what differs
 * from `previousStoragePrefix`: the changed and removed pages, the includes
 * they may use, and the import's drift and coverage files. Pages that did not
 * change are not read, so the cost follows the edit and not the site.
 */
export async function reviewStoredPublish(input: {
  store: BlobStore;
  storagePrefix: string;
  previousStoragePrefix?: string | null;
  mode: "import" | "later";
}): Promise<PublishChecks> {
  const storagePrefix = normalize(input.storagePrefix);
  const current = await readOutputManifest(input.store, storagePrefix);
  if (!current) throw new Error("The snapshot has not been built.");
  const previousPrefix = input.previousStoragePrefix
    ? normalize(input.previousStoragePrefix)
    : null;
  const previous = previousPrefix ? await readOutputManifest(input.store, previousPrefix) : null;
  const diff = previous
    ? diffManifests({ files: previous.files }, { files: current.files })
    : undefined;
  const root = mkdtempSync(join(tmpdir(), "flagstage-review-"));
  const sourceDir = join(root, "src");
  const outputDir = join(root, "out");
  try {
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(outputDir, { recursive: true });
    const scope =
      input.mode === "later" && previous && previousPrefix && diff
        ? await changedPages(input.store, storagePrefix, previousPrefix, diff)
        : null;
    if (scope && previous && previousPrefix && diff) {
      await downloadSource(
        input.store,
        storagePrefix,
        sourceDir,
        (path) => isReviewSupport(path, scope.covered) || scope.pages.has(path)
      );
      await downloadOutput(
        input.store,
        storagePrefix,
        current,
        diff.changed.filter(isHtmlKey),
        outputDir
      );
      const previousDir = join(root, "prev");
      mkdirSync(previousDir, { recursive: true });
      await downloadOutput(
        input.store,
        previousPrefix,
        previous,
        [...diff.changed, ...diff.removed].filter(isHtmlKey),
        previousDir
      );
      return reviewPublish({
        sourceDir,
        outputDir,
        previousDir,
        diff,
        mode: "later",
        driftPages: scope.pages
      });
    }
    await downloadSource(input.store, storagePrefix, sourceDir);
    await downloadOutput(
      input.store,
      storagePrefix,
      current,
      Object.keys(current.files),
      outputDir
    );
    let previousDir: string | undefined;
    if (input.mode === "later" && previous && previousPrefix && diff) {
      previousDir = join(root, "prev");
      mkdirSync(previousDir, { recursive: true });
      await downloadOutput(
        input.store,
        previousPrefix,
        previous,
        [...diff.changed, ...diff.removed].filter(isHtmlKey),
        previousDir
      );
    }
    return reviewPublish({ sourceDir, outputDir, previousDir, diff, mode: input.mode });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * HTML pages a later review has to look at: pages whose built output differs,
 * and pages whose source differs even when the output does not, such as an
 * include line replaced by identical inline markup. Null when the source of
 * either snapshot has no manifest, which means every page has to be read.
 * `covered` says the snapshot has `covered.json`, so the baseline is not needed.
 */
async function changedPages(
  store: BlobStore,
  storagePrefix: string,
  previousPrefix: string,
  diff: BuildDiff
): Promise<{ pages: Set<string>; covered: boolean } | null> {
  const [now, before] = await Promise.all([
    readSourceManifest(store, storagePrefix),
    readSourceManifest(store, previousPrefix)
  ]);
  if (!now || !before) return null;
  const pages = new Set<string>([...diff.changed, ...diff.removed].filter(isHtmlKey));
  for (const [path, entry] of Object.entries(now.files)) {
    if (before.files[path]?.hash !== entry.hash && isHtmlKey(path)) pages.add(path);
  }
  for (const path of Object.keys(before.files)) {
    if (!now.files[path] && isHtmlKey(path)) pages.add(path);
  }
  return { pages, covered: Object.hasOwn(now.files, COVERED_PATH) };
}

/**
 * Files every review reads, whatever changed: includes and the import's checks.
 * The baseline holds the text of every crawled page, so it is read only when
 * the short `covered.json` is missing.
 */
function isReviewSupport(path: string, covered: boolean): boolean {
  return (
    path.startsWith("_inc/") ||
    path === ".flagstage/drift.json" ||
    (path === BASELINE_PATH && !covered) ||
    path === COVERED_PATH ||
    path === PLUGINS_PATH ||
    path === ".flagstage/listings.json"
  );
}

/** A replaced or removed image can change the markup of any page that names it, so the pages are read again. */
function isRasterPath(path: string): boolean {
  return /\.(?:jpe?g|png|webp)$/i.test(path);
}

function isHtmlKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

function isSafeRelative(relative: string): boolean {
  if (!relative || relative.endsWith("/")) return false;
  return !relative.split("/").some((part) => part === "" || part === "." || part === "..");
}

function normalize(prefix: string): string {
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

async function downloadSource(
  store: BlobStore,
  storagePrefix: string,
  dir: string,
  keep?: (path: string) => boolean
): Promise<void> {
  await downloadOpenSource(await openSource(store, storagePrefix), dir, keep);
}

async function downloadOpenSource(
  source: OpenSource,
  dir: string,
  keep?: (path: string) => boolean
): Promise<void> {
  const write = (relative: string, body: Uint8Array) => {
    if (!isSafeRelative(relative)) return;
    const abs = join(dir, relative);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  };
  const paths = [...source.refs.keys()];
  const wanted = keep ? paths.filter(keep) : paths;
  await mapLimit(wanted, SNAPSHOT_DOWNLOAD_CONCURRENCY, async (path) => {
    const object = await source.get(path);
    if (object) write(path, object.body);
  });
}

async function downloadOutput(
  store: BlobStore,
  storagePrefix: string,
  manifest: OutputManifest,
  keys: readonly string[],
  dir: string
): Promise<void> {
  await mapLimit(
    keys.filter((key) => isSafeRelative(key)),
    SNAPSHOT_DOWNLOAD_CONCURRENCY,
    async (key) => {
      const object = await store.get(outputObjectKey(storagePrefix, manifest, key));
      if (!object) return;
      const abs = join(dir, key);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, object.body);
    }
  );
}

/**
 * Like {@link ensureOutput}, for a snapshot about to go live for the first
 * time: an existing build is kept only when it was made from the source the
 * snapshot has now and left no embed as a link. One made from another source,
 * that left a link, or that did not record what it left, is built again. A
 * second build of the same source can change only its embeds.
 */
export async function ensureFinishedOutput(input: {
  store: BlobStore;
  siteId: string;
  storagePrefix: string;
  previousStoragePrefix?: string | null;
}): Promise<OutputManifest> {
  const existing = await readOutputManifest(input.store, input.storagePrefix);
  if (existing && (await isFinishedBuild(input.store, input.storagePrefix, existing))) {
    return existing;
  }
  await materializeOutput(input);
  const built = await readOutputManifest(input.store, input.storagePrefix);
  if (!built) throw new Error("The snapshot could not be built.");
  return built;
}
