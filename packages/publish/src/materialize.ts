import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  BASELINE_PATH,
  COVERED_PATH,
  buildSite,
  diffManifests,
  reviewPublish,
  type BuildDiff,
  type BuildManifest,
  type PublishChecks
} from "@flagstage/sitebuild";
import {
  blobKey,
  blobPrefix,
  ensureSourceLayout,
  forEachSourceFile,
  manifestKey,
  mapLimit,
  openSource,
  outputObjectKey,
  readOutputManifest,
  readSourceManifest,
  type BlobStore,
  type OutputManifest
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
 * Build `src/` into public files and store what is new.
 *
 * Output bytes live in the site's blob pool, keyed by hash. A page that needs
 * no stitching has the same bytes as its source, so it is already stored. A
 * built file is uploaded only when no snapshot the build was compared with
 * (the source, the previous output, or this snapshot's earlier build) lists
 * its hash. Nothing is copied or deleted: the output manifest names the files
 * and the previous snapshot is untouched, so a rollback needs no storage work.
 *
 * Running this again is safe.
 */
export async function materializeOutput(input: {
  store: BlobStore;
  siteId: string;
  storagePrefix: string;
  /** Snapshot whose output manifest the new build is diffed against. */
  previousStoragePrefix?: string | null;
}): Promise<{ manifest: BuildManifest; diff: BuildDiff }> {
  const storagePrefix = normalize(input.storagePrefix);
  const pool = blobPrefix(input.siteId);
  const previous = input.previousStoragePrefix
    ? await readOutputManifest(input.store, input.previousStoragePrefix)
    : null;

  const stored = new Set<string>();
  const sourceManifest = await readSourceManifest(input.store, storagePrefix);
  if (sourceManifest?.blobs === pool) {
    for (const entry of Object.values(sourceManifest.files)) stored.add(entry.hash);
  }
  for (const known of [previous, await readOutputManifest(input.store, storagePrefix)]) {
    if (known?.blobs !== pool) continue;
    for (const hash of Object.values(known.files)) stored.add(hash);
  }

  const root = mkdtempSync(join(tmpdir(), "flagstage-publish-"));
  const sourceDir = join(root, "src");
  const outputDir = join(root, "out");
  try {
    mkdirSync(sourceDir, { recursive: true });
    await downloadSource(input.store, storagePrefix, sourceDir);
    const result = buildSite({
      sourceDir,
      outputDir,
      previous: previous ? { files: previous.files } : undefined
    });
    const uploads = new Map<string, string>();
    for (const [key, hash] of Object.entries(result.manifest.files)) {
      if (!stored.has(hash) && !uploads.has(hash)) uploads.set(hash, key);
    }
    await mapLimit([...uploads], SNAPSHOT_DOWNLOAD_CONCURRENCY, async ([hash, key]) => {
      await input.store.put(
        blobKey(pool, hash),
        readFileSync(join(outputDir, key)),
        "application/octet-stream"
      );
    });
    const manifest: OutputManifest = { files: result.manifest.files, blobs: pool };
    await input.store.put(
      manifestKey(storagePrefix),
      encoder.encode(JSON.stringify(manifest)),
      "application/json"
    );
    return { manifest: result.manifest, diff: result.diff };
  } finally {
    rmSync(root, { recursive: true, force: true });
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
    path === ".flagstage/listings.json"
  );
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
  const write = (relative: string, body: Uint8Array) => {
    if (!isSafeRelative(relative)) return;
    const abs = join(dir, relative);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  };
  if (!keep) {
    await forEachSourceFile(store, storagePrefix, write);
    return;
  }
  const source = await openSource(store, storagePrefix);
  const wanted = [...source.refs.keys()].filter(keep);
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
