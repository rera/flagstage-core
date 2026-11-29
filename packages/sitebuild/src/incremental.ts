import { COLLECTIONS_PATH, PluginBuild } from "@flagstage/plugins";

import { SiteBuildError } from "./errors";
import {
  articleFrom,
  renderListingsFrom,
  type ListingArticle,
  type ListingsSource
} from "./listings";
import { diffManifests, manifestFrom, sha256 } from "./manifest";
import { createStitcherWith, listIncludes, type IncludeReader } from "./stitch";
import type { BuildDiff, BuildIndex, BuildManifest } from "./types";
import { PRIVATE_DIRECTORIES } from "./build";

const INCLUDE_MARK = "<!--#include";
const LISTINGS_PATH = ".flagstage/listings.json";
const DEFAULT_TEMPLATE = "_templates/listing.html";
const PRIVATE = new Set<string>(PRIVATE_DIRECTORIES);
const TEMPLATES = "_templates/";

export interface IncrementalOptions {
  previous: { manifest: BuildManifest; index: BuildIndex };
  /** Source paths that are new, or whose bytes differ from the source the previous build read. */
  changed: readonly string[];
  /** Source paths the previous build read that are gone. */
  removed: readonly string[];
  /** Every source path of the new tree. */
  paths: ReadonlySet<string>;
  /** Bytes of a path in the new tree. */
  read(path: string): Promise<Buffer | null>;
}

export interface IncrementalResult {
  manifest: BuildManifest;
  diff: BuildDiff;
  index: BuildIndex;
  /** Built bytes of every key in `diff.changed`. Nothing else is held. */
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
 * A site with `.flagstage/collections.json` keeps its content index in the
 * build index. Only the records of changed pages are replaced. Pages with
 * collection blocks are rendered again when a record, the collections file,
 * or a template changed, and left as they are otherwise.
 *
 * The result is what {@link buildSite} would produce for the whole tree. It
 * returns null when the previous build does not hold enough to know that
 * (listings or collections were switched on or off), and the caller builds
 * the whole site. The caller also builds the whole site when a plugin has a
 * build hook, since this function runs no plugin.
 */
export async function buildIncremental(
  options: IncrementalOptions
): Promise<IncrementalResult | null> {
  const { previous, paths } = options;
  const wantsListings = paths.has(LISTINGS_PATH);
  if (wantsListings && !previous.index.articles) return null;
  const wantsContent = paths.has(COLLECTIONS_PATH);
  if (wantsContent !== (previous.index.content !== undefined)) return null;

  let reads = 0;
  const readBytes = async (path: string): Promise<Buffer | null> => {
    reads += 1;
    return options.read(path);
  };

  const includes = { ...previous.index.includes };
  const nested = { ...previous.index.nested };
  const articles: Record<string, ListingArticle> = { ...(previous.index.articles ?? {}) };
  const files = { ...previous.manifest.files };
  const rebuilt = new Map<string, Buffer>();

  const fragments = new Map<string, string>();
  const stitch = lazyStitcher(fragments, paths, readBytes);

  const held = new Map<string, string>();
  if (wantsContent) {
    for (const path of paths) {
      if (path !== COLLECTIONS_PATH && !path.startsWith(TEMPLATES)) continue;
      const body = await readBytes(path);
      if (body) held.set(path, body.toString("utf8"));
    }
  }
  const content = wantsContent
    ? PluginBuild.create({
        configText: null,
        readFile: (path) => held.get(path) ?? null,
        previous: previous.index.content
      })
    : null;
  if (wantsContent && !content) return null;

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
    fragments.set(`/${path}`, text);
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
    content?.remove(path);
  }

  async function rebuild(rel: string): Promise<void> {
    if (!paths.has(rel)) return;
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
    if (content && isHtml(rel)) out = Buffer.from(content.page(rel, out.toString("utf8")), "utf8");
    rebuilt.set(rel, out);
    files[rel] = sha256(out);
  }

  for (const rel of [...pages].sort()) await rebuild(rel);

  const rendered = new Map<string, Buffer>();
  let collectionPages = previous.index.collectionPages ?? [];
  if (content) {
    const rules = [...options.changed, ...options.removed].some(
      (path) => path === COLLECTIONS_PATH || path.startsWith(TEMPLATES)
    );
    if (rules || content.changedRecords().size > 0) {
      for (const rel of collectionPages) if (!pages.has(rel)) await rebuild(rel);
    }
    const fed = new Set([...pages, ...collectionPages].filter((rel) => rebuilt.has(rel)));
    for (const file of content.finish({ changed: { all: false, paths: fed } })) {
      const body = Buffer.from(file.body);
      rendered.set(file.path, body);
      files[file.path] = sha256(body);
    }
    const removedPages = new Set(options.removed);
    collectionPages = [
      ...new Set([
        ...collectionPages.filter((rel) => !rebuilt.has(rel) && !removedPages.has(rel)),
        ...content.collectionPages()
      ])
    ].sort();
  }

  const listed = new Map<string, Buffer>();
  if (wantsListings) {
    const source = await listingsSource(paths, readBytes);
    for (const file of renderListingsFrom(source, Object.values(articles))) {
      let text = file.html;
      if (text.includes(INCLUDE_MARK)) text = await stitch(text, file.rel);
      listed.set(file.rel, Buffer.from(text, "utf8"));
    }
  }
  for (const key of previous.index.listings) {
    if (listed.has(key) || rebuilt.has(key)) continue;
    if (paths.has(key) && isPublicPath(key)) await rebuild(key);
    else delete files[key];
  }
  for (const [key, out] of listed) {
    files[key] = sha256(out);
  }

  const manifest = manifestFrom(new Map(Object.entries(files)));
  const diff = diffManifests(previous.manifest, manifest);
  const outputs = new Map<string, Buffer>();
  for (const key of diff.changed) {
    const out = rendered.get(key) ?? listed.get(key) ?? rebuilt.get(key);
    if (!out) throw new Error(`No built bytes for ${key}`);
    outputs.set(key, out);
  }
  const index: BuildIndex = {
    version: 1,
    includes,
    nested,
    ...(wantsListings ? { articles } : {}),
    listings: [...listed.keys()].sort(),
    ...(content ? { content: content.records(), collectionPages } : {})
  };
  return { manifest, diff, index, outputs, reads };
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
  read: (path: string) => Promise<Buffer | null>
): (text: string, page: string) => Promise<string> {
  const reader: IncludeReader = (virtual, where) => {
    const text = fragments.get(virtual);
    if (text !== undefined) return text;
    if (paths.has(virtual.slice(1))) throw new NeedFragment(virtual);
    throw new SiteBuildError("missing-include", `Missing include "${virtual}" (from ${where})`);
  };
  const stitcher = createStitcherWith(reader);
  return async (text, page) => {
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
