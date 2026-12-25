import { streamAsset } from "./stream-asset";
import { createHash } from "node:crypto";

import { ASSET_MAP_PATH, PLUGINS_PATH, isHtmlPath } from "@flagstage/plugins";
import {
  buildIncremental,
  BASELINE_PARTS_PREFIX,
  diffManifests,
  reviewSnapshot,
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
  loadSourceManifest,
  manifestKey,
  readOutputFile,
  openSource,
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
 * its hash. Legacy files are copied into the pool while their source stays intact.
 *
 * When the previous snapshot left a build index and both sources have
 * manifests, only what the source changes reach is read and rebuilt: the
 * changed pages, the pages that name a changed fragment, and the listings
 * and other files plugins generate.
 * First builds visit one page at a time and reuse stored media by hash.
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
  const sourceManifest = await loadSourceManifest(input.store, {
    siteId: input.siteId,
    storagePrefix,
    persistLegacy: false
  });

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

  const source = sourceFromManifest(input.store, sourceManifest);
  const prior = await previousBuild({
    store: input.store,
    pool,
    previous,
    previousPrefix,
    source: sourceManifest
  });
  const build = async (base: typeof prior) => {
    const stage = await pageStage(source, base ? (base.embedPages ?? {}) : undefined);
    const processed = new Set<string>();
    const paths = new Set(source.refs.keys());
    const result = await buildIncremental({
      previous: base?.previous,
      changed: base?.changed ?? [...paths],
      removed: base?.removed ?? [],
      paths,
      read: async (path) => {
        const object = await source.get(path);
        return object ? Buffer.from(object.body) : null;
      },
      streamAsset: async (path, expand) => {
        const ref = source.refs.get(path);
        if (!ref?.hash) return;
        const downloadType = sourceManifest.files[path]?.downloadType;
        if (isHtmlKey(path) && !downloadType) return;
        return streamAsset(input.store, pool, { ...ref, hash: ref.hash, downloadType }, expand);
      },
      emit: async (key, body) => {
        processed.add(key);
        if (stage && isHtmlPath(key))
          body = Buffer.from(await stage.page(key, body.toString("utf8")));
        return writeVariant(key, body);
      },
      plugins: { site: { siteId: input.siteId, appOrigin: process.env.APP_URL } }
    });
    if (!result) return null;
    let manifest = result.manifest;
    if (stage) {
      const files = manifest.files;
      const retry = await stage.retryPages((path) => Object.hasOwn(files, path));
      for (const key of retry) {
        if (processed.has(key)) continue;
        const object = await input.store.get(blobKey(pool, files[key] as string));
        if (!object) continue;
        const html = Buffer.from(object.body).toString("utf8");
        const resolved = await stage.retry(key, html);
        if (resolved !== html) files[key] = await writeVariant(key, Buffer.from(resolved));
      }
      manifest = withVariants(files, stage);
      await stage.finish();
    }
    await storeBuild(
      input.store,
      storagePrefix,
      pool,
      manifest,
      result.index,
      sourceManifest,
      stage?.pending() ?? (base ? undefined : {})
    );
    return {
      manifest,
      diff: diffManifests({ files: previous?.files ?? {} }, manifest),
      incremental: Boolean(base)
    };
  };
  const built = prior ? await build(prior) : null;
  const result = built ?? (await build(null));
  if (!result) throw new Error("Could not build the snapshot");
  return result;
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
  return fingerprint(
    Object.fromEntries(
      Object.entries(source.files).map(([k, v]) => [
        k,
        v.downloadType ? v.hash + ":" + v.downloadType : v.hash
      ])
    )
  );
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
  for (const [path, entry] of Object.entries(source?.files ?? {})) {
    if (entry.downloadType && manifest.files[path] === entry.hash)
      (output.downloads ??= {})[path] = entry.downloadType;
  }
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

async function previousBuild(input: {
  store: BlobStore;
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
    if (
      previousSource.files[path]?.hash !== entry.hash ||
      previousSource.files[path]?.downloadType !== entry.downloadType
    )
      changed.push(path);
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

  return {
    previous: { manifest: { files: previous.files }, index },
    changed,
    removed,
    embedPages: stored.embedPages
  };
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
 * The first publish of an import compares pages with their crawled inventory. A later publish reads only what differs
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

  const pages =
    input.mode === "later" && previousPrefix && diff
      ? await changedPages(input.store, storagePrefix, previousPrefix, diff)
      : undefined;
  const source = await openSource(input.store, storagePrefix);
  const decoder = new TextDecoder();
  return reviewSnapshot({
    mode: input.mode,
    diff,
    driftPages: pages,
    baselineParts: [...source.refs.keys()].filter((path) => path.startsWith(BASELINE_PARTS_PREFIX)),
    source: async (path) => {
      if (source.manifest?.files[path]?.downloadType) return null;
      const object = await source.get(path);
      return object ? decoder.decode(object.body) : null;
    },
    output: async (path, before) => {
      if (!isHtmlKey(path) || (before ? previous : current)?.downloads?.[path]) return null;
      const object =
        before && previousPrefix && previous
          ? await readOutputFile(input.store, previousPrefix, previous, path)
          : await readOutputFile(input.store, storagePrefix, current, path);
      return object ? decoder.decode(object.body) : null;
    }
  });
}

/**
 * HTML pages a later review has to look at: pages whose built output differs,
 * and pages whose source differs even when the output does not, such as an
 * include line replaced by identical inline markup. Undefined when the source of
 * either snapshot has no manifest, which means every page has to be read.
 */
async function changedPages(
  store: BlobStore,
  storagePrefix: string,
  previousPrefix: string,
  diff: BuildDiff
): Promise<Set<string> | undefined> {
  const [now, before] = await Promise.all([
    readSourceManifest(store, storagePrefix),
    readSourceManifest(store, previousPrefix)
  ]);
  if (!now || !before) return undefined;
  const pages = new Set<string>([...diff.changed, ...diff.removed].filter(isHtmlKey));
  for (const [path, entry] of Object.entries(now.files)) {
    if (before.files[path]?.hash !== entry.hash && isHtmlKey(path)) pages.add(path);
  }
  for (const path of Object.keys(before.files)) {
    if (!now.files[path] && isHtmlKey(path)) pages.add(path);
  }
  return pages;
}

/** A replaced or removed image can change the markup of any page that names it, so the pages are read again. */
function isRasterPath(path: string): boolean {
  return /\.(?:jpe?g|png|webp)$/i.test(path);
}

function isHtmlKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

function normalize(prefix: string): string {
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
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
