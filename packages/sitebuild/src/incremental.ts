import { ASSET_MAP_PATH, PLUGINS_PATH, type GeneratedFile } from "@flagstage/plugins";

import {
  ALERTS_SCRIPT_HASH,
  ALERTS_SCRIPT_PATH,
  alertsScriptBytes,
  withAlertsScript
} from "./alerts-script";
import { SiteBuildError } from "./errors";
import { articleFrom, listingPages, type ListingArticle, type ListingsSource } from "./listings";
import { diffManifests, manifestFrom, sha256 } from "./manifest";
import { createStitcherWith, listIncludes, type IncludeReader } from "./stitch";
import type { BuildDiff, BuildIndex, BuildManifest, BuildSiteOptions } from "./types";
import { PRIVATE_DIRECTORIES, pluginBuildFor, withPlugins } from "./build";

const FRAGMENT_CACHE_BYTES = 8 * 1024 * 1024;
const INCLUDE_MARK = "<!--#include";
const LISTINGS_PATH = ".flagstage/listings.json";
const DEFAULT_TEMPLATE = "_templates/listing.html";
const PRIVATE = new Set<string>(PRIVATE_DIRECTORIES);

export interface IncrementalOptions {
  /** Omit previous for a first build. An output sink stores each page as it finishes. */
  emit?: (key: string, body: Buffer) => Promise<string>;
  streamAsset?: (
    key: string,
    expand: (directive: string) => Promise<string>
  ) => Promise<string | undefined>;
  previous?: { manifest: BuildManifest; index: BuildIndex };
  /** Source paths that are new, or whose bytes differ from the source the previous build read. */
  changed: readonly string[];
  /** Source paths the previous build read that are gone. */
  removed: readonly string[];
  /** Every source path of the new tree. */
  paths: ReadonlySet<string>;
  /** Bytes of a path in the new tree. */
  read(path: string): Promise<Buffer | null>;
  /** The same site context a full build gets. */
  plugins?: BuildSiteOptions["plugins"];
}

export interface IncrementalResult {
  manifest: BuildManifest;
  diff: BuildDiff;
  index: BuildIndex;
  /** Built bytes for changed keys, empty when emit handles the output. */
  outputs: Map<string, Buffer>;
  /** Source files read to build it. */
  reads: number;
}

/** True for a file the build publishes: no directory above it is private. */
export function isPublicPath(rel: string): boolean {
  const parts = rel.split("/");
  return !parts.slice(0, -1).some((part) => PRIVATE.has(part));
}

/**
 * Rebuild only what a set of source changes can have changed.
 *
 * A changed page is rebuilt. A page that names a changed fragment, directly
 * or through another fragment, is stitched again. Listing pages are rendered
 * again from the facts of every dated page, which are kept in the index, and
 * only the ones whose bytes differ are reported. Pages nothing touched are
 * not read.
 *
 * Plugins with build hooks take part. A rebuilt page is indexed and
 * transformed again. The index records of the other pages are kept in the
 * build index, so `generate` sees the whole site and writes every file it
 * would write, and only the ones whose bytes differ are reported. The files a
 * plugin reads while it generates are fetched as it asks for them.
 *
 * The result is what {@link buildSite} would produce for the whole tree. It
 * returns null when the previous build does not hold enough to know that
 * (listings were switched on, or the plugin config, a plugin's version, or the
 * asset map changed), and the caller builds the whole site.
 */
export async function buildIncremental(
  options: IncrementalOptions
): Promise<IncrementalResult | null> {
  const { paths } = options;
  const previous: NonNullable<IncrementalOptions["previous"]> = options.previous ?? {
    manifest: { files: {} },
    index: {
      version: 1,
      includes: {},
      nested: {},
      articles: {},
      listings: [],
      alertsScript: ALERTS_SCRIPT_HASH
    }
  };
  const wantsListings = paths.has(LISTINGS_PATH);
  if (wantsListings && !previous.index.articles) return null;
  // Pages built before the alerts script was written have no tag, and only changed pages are rebuilt.
  if (previous.index.alertsScript !== ALERTS_SCRIPT_HASH) return null;

  let reads = 0;
  const readBytes = async (path: string): Promise<Buffer | null> => {
    reads += 1;
    return options.read(path);
  };

  const fragments = new Map<string, string>();
  const known = new Map<string, string | null>();
  const wanted = new Set<string>();
  const held = (path: string): string | null | undefined =>
    known.has(path) ? known.get(path) : isFragment(path) ? fragments.get(`/${path}`) : undefined;
  const configBytes = paths.has(PLUGINS_PATH) ? await readBytes(PLUGINS_PATH) : null;
  // A page transform reads the asset map and cannot wait for a fetch, so it is held first.
  if (configBytes && paths.has(ASSET_MAP_PATH)) {
    known.set(ASSET_MAP_PATH, (await readBytes(ASSET_MAP_PATH))?.toString("utf8") ?? null);
  }
  const plugins = pluginBuildFor(
    configBytes?.toString("utf8") ?? null,
    options.plugins?.site,
    (path) => {
      if (path.startsWith("/") || path.split("/").includes("..")) return null;
      const text = held(path);
      if (text !== undefined) return text;
      if (paths.has(path)) wanted.add(path);
      return null;
    }
  );
  if (
    options.previous &&
    (plugins?.fingerprint ?? null) !== (previous.index.plugins?.fingerprint ?? null)
  )
    return null;
  // Every page that has an image depends on the asset map, so a change to it is a full build.
  if (
    options.previous &&
    plugins &&
    [...options.changed, ...options.removed].includes(ASSET_MAP_PATH)
  )
    return null;

  const includes = { ...previous.index.includes };
  const nested = { ...previous.index.nested };
  const articles: Record<string, ListingArticle> = { ...(previous.index.articles ?? {}) };
  const files = { ...previous.manifest.files };
  const rebuilt = new Map<string, Buffer>();

  let fragmentBytes = 0;

  const changedFragments = new Set<string>();
  for (const path of [...options.changed, ...options.removed]) {
    if (isFragment(path)) changedFragments.add(`/${path}`);
  }
  for (const path of options.removed) {
    if (isFragment(path)) delete nested[`/${path}`];
  }
  for (const path of options.changed) {
    if (!isFragment(path)) continue;
    const body = await readBytes(path);
    if (!body) continue;
    const text = body.toString("utf8");
    if (fragmentBytes + body.length <= FRAGMENT_CACHE_BYTES) {
      fragments.set(`/${path}`, text);
      fragmentBytes += body.length;
    }
    if (!text.includes(INCLUDE_MARK)) {
      delete nested[`/${path}`];
      continue;
    }
    try {
      nested[`/${path}`] = listIncludes(text, path);
    } catch (error) {
      if (!(error instanceof SiteBuildError)) throw error;
      delete nested[`/${path}`];
    }
  }

  const stitch = lazyStitcher(fragments, paths, readBytes, fragmentBytes);
  const stale = reaching(changedFragments, nested);
  const pages = new Set<string>();
  for (const path of options.changed) if (isPublicPath(path)) pages.add(path);
  for (const [page, named] of Object.entries(includes)) {
    if (named.some((virtual) => stale.has(virtual))) pages.add(page);
  }
  for (const path of options.removed) {
    if (!isPublicPath(path)) continue;
    pages.delete(path);
    delete files[path];
    delete includes[path];
    delete articles[path];
  }

  if (plugins) {
    const removedPages = new Set(options.removed);
    plugins.seed(
      (previous.index.plugins?.pages ?? []).filter(
        (facts) => paths.has(facts.path) && !pages.has(facts.path) && !removedPages.has(facts.path)
      )
    );
  }

  async function rebuild(rel: string, indexed = true): Promise<void> {
    if (!paths.has(rel)) return;

    const dependencies = new Set<string>();
    const existing = await options.streamAsset?.(rel, async (directive) => {
      for (const virtual of listIncludes(directive, rel)) dependencies.add(virtual);
      return stitch(directive, rel);
    });
    if (existing) {
      files[rel] = existing;
      if (dependencies.size) includes[rel] = [...dependencies];
      else delete includes[rel];
      return;
    }
    const body = await readBytes(rel);
    if (!body) return;
    let out = body;
    let text: string | null = null;
    if (body.includes(INCLUDE_MARK)) {
      const raw = body.toString("utf8");
      text = await stitch(raw, rel);
      out = Buffer.from(text, "utf8");
      includes[rel] = listIncludes(raw, rel);
    } else {
      delete includes[rel];
    }
    if (wantsListings && isHtml(rel)) {
      const article = articleFrom(rel, text ?? body.toString("utf8"));
      if (article) articles[rel] = article;
      else delete articles[rel];
    }
    if (plugins && isHtml(rel)) {
      const html = out.toString("utf8");
      out = Buffer.from(
        withPlugins(() => (indexed ? plugins.page(rel, html) : plugins.transform(rel, html))),
        "utf8"
      );
    }
    if (isHtml(rel)) out = withAlertsScript(out);
    if (!options.emit) rebuilt.set(rel, out);
    files[rel] = options.emit ? await options.emit(rel, out) : sha256(out);
  }

  for (const rel of [...pages].sort()) await rebuild(rel);

  const listed = new Set<string>();
  async function generated(key: string, out: Buffer) {
    listed.add(key);
    if (!options.emit) rebuilt.set(key, out);
    files[key] = options.emit ? await options.emit(key, out) : sha256(out);
  }
  if (wantsListings) {
    const source = await listingsSource(paths, readBytes);
    for (const file of listingPages(source, Object.values(articles))) {
      let text = file.html;
      if (text.includes(INCLUDE_MARK)) text = await stitch(text, file.rel);
      if (plugins) text = withPlugins(() => plugins.transform(file.rel, text));
      await generated(file.rel, withAlertsScript(Buffer.from(text, "utf8")));
    }
  }
  if (plugins) {
    const changedPages = new Set([...pages, ...options.removed].filter(isHtml));
    for (const file of await generate(plugins, { all: false, paths: changedPages })) {
      const replaced = (paths.has(file.path) && isPublicPath(file.path)) || listed.has(file.path);
      if (replaced && !file.replaces) {
        throw new SiteBuildError(
          "bad-plugins",
          `A plugin generated ${file.path}, which the site already has. (${PLUGINS_PATH})`
        );
      }
      const body = Buffer.from(file.body);
      await generated(file.path, isHtml(file.path) ? withAlertsScript(body) : body);
    }
  }
  if (!paths.has(ALERTS_SCRIPT_PATH) && !listed.has(ALERTS_SCRIPT_PATH))
    await generated(ALERTS_SCRIPT_PATH, alertsScriptBytes());
  for (const key of previous.index.listings) {
    if (listed.has(key) || pages.has(key)) continue;
    if (paths.has(key) && isPublicPath(key)) await rebuild(key, false);
    else delete files[key];
  }

  const manifest = manifestFrom(new Map(Object.entries(files)));
  const diff = diffManifests(previous.manifest, manifest);
  const outputs = new Map<string, Buffer>();
  if (!options.emit)
    for (const key of diff.changed) {
      const out = rebuilt.get(key);
      if (!out) throw new Error(`No built bytes for ${key}`);
      outputs.set(key, out);
    }
  const index: BuildIndex = {
    version: 1,
    includes,
    nested,
    ...(wantsListings ? { articles } : {}),
    listings: [...listed.keys()].sort(),
    alertsScript: ALERTS_SCRIPT_HASH,
    ...(plugins ? { plugins: { fingerprint: plugins.fingerprint, pages: plugins.indexed() } } : {})
  };
  return { manifest, diff, index, outputs, reads };

  /**
   * `finish` is synchronous, so a file a plugin reads that is not held yet is
   * fetched and the run is made again. The hooks only read, so running one
   * twice is safe.
   */
  async function generate(
    run: NonNullable<typeof plugins>,
    changed: { all: false; paths: ReadonlySet<string> }
  ): Promise<GeneratedFile[]> {
    const include = createStitcherWith((virtual, where) => {
      const text = fragments.get(virtual);
      if (text !== undefined) return text;
      if (!paths.has(virtual.slice(1)) || known.get(virtual.slice(1)) === null) {
        throw new SiteBuildError("missing-include", `Missing include "${virtual}" (from ${where})`);
      }
      wanted.add(virtual.slice(1));
      throw new NeedFragment(virtual);
    });
    const prepare = (path: string, html: string) =>
      html.includes(INCLUDE_MARK) ? include.stitch(html, path) : html;
    for (;;) {
      try {
        const files = withPlugins(() =>
          run.finish({ changed: options.previous ? changed : undefined, prepare })
        );
        if (wanted.size === 0) return files;
      } catch (error) {
        if (wanted.size === 0) throw error;
      }
      for (const path of [...wanted]) {
        const text = (await readBytes(path))?.toString("utf8") ?? null;
        if (text !== null && isFragment(path)) fragments.set(`/${path}`, text);
        else known.set(path, text);
      }
      wanted.clear();
    }
  }
}

function isFragment(path: string): boolean {
  return path.startsWith("_inc/");
}

function isHtml(rel: string): boolean {
  const lower = rel.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

/** Fragments that are `changed`, and every fragment that names one of them, however deep. */
function reaching(changed: ReadonlySet<string>, nested: Record<string, string[]>): Set<string> {
  const stale = new Set(changed);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [fragment, named] of Object.entries(nested)) {
      if (stale.has(fragment)) continue;
      if (named.some((virtual) => stale.has(virtual))) {
        stale.add(fragment);
        grew = true;
      }
    }
  }
  return stale;
}

/** Thrown by the reader for a fragment that exists but has not been fetched yet. */
class NeedFragment extends Error {
  constructor(readonly virtual: string) {
    super(`Need ${virtual}`);
  }
}

/**
 * A stitcher over fragments fetched on demand. The stitcher is synchronous,
 * so a fragment it asks for that is not held yet is fetched and the page is
 * stitched again. A fragment that is not in the tree fails as it does in a
 * full build.
 */
function lazyStitcher(
  fragments: Map<string, string>,
  paths: ReadonlySet<string>,
  read: (path: string) => Promise<Buffer | null>,
  cachedBytes: number
): (text: string, page: string) => Promise<string> {
  const reader: IncludeReader = (virtual, where) => {
    const text = fragments.get(virtual);
    if (text !== undefined) return text;
    if (paths.has(virtual.slice(1))) throw new NeedFragment(virtual);
    throw new SiteBuildError("missing-include", `Missing include "${virtual}" (from ${where})`);
  };
  let stitcher = createStitcherWith(reader);
  return async (text, page) => {
    // Finish a page with its dependencies, then release both raw and expanded
    // fragments together. A later page can fetch them again on demand.
    if (cachedBytes > FRAGMENT_CACHE_BYTES) {
      fragments.clear();
      stitcher = createStitcherWith(reader);
      cachedBytes = 0;
    }
    for (;;) {
      try {
        return stitcher.stitch(text, page);
      } catch (error) {
        if (!(error instanceof NeedFragment)) throw error;
        const body = await read(error.virtual.slice(1));
        if (!body) {
          throw new SiteBuildError(
            "missing-include",
            `Missing include "${error.virtual}" (from ${page})`
          );
        }
        cachedBytes += body.length;
        fragments.set(error.virtual, body.toString("utf8"));
      }
    }
  };
}

async function listingsSource(
  paths: ReadonlySet<string>,
  read: (path: string) => Promise<Buffer | null>
): Promise<ListingsSource> {
  const config = (await read(LISTINGS_PATH))?.toString("utf8") ?? null;
  let template = DEFAULT_TEMPLATE;
  if (config !== null) {
    try {
      const parsed = JSON.parse(config.replace(/^\uFEFF/, "")) as { template?: unknown };
      if (typeof parsed.template === "string") template = parsed.template;
    } catch {
      // The listings renderer reports an unreadable config.
    }
  }
  const templates = new Map<string, string>();
  if (paths.has(template)) {
    const body = await read(template);
    if (body) templates.set(template, body.toString("utf8"));
  }
  return {
    config: () => config,
    template: (rel) => templates.get(rel) ?? null,
    exists: (rel) => paths.has(rel)
  };
}
