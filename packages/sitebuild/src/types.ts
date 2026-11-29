import type { PageFacts } from "@flagstage/plugins";

import type { ListingArticle } from "./listings";

/**
 * What a build learned that the next build can reuse instead of reading the
 * whole site again. It is derived from the source and holds no page content.
 */
export interface BuildIndex {
  version: 1;
  /** Shared fragments each stitched file names directly, as `/_inc/...` paths. */
  includes: Record<string, string[]>;
  /** Shared fragments each fragment names directly. */
  nested: Record<string, string[]>;
  /** Listing facts for each dated HTML page. Absent when the site has no listings config. */
  articles?: Record<string, ListingArticle>;
  /** Public keys the build generated, such as listings, which may replace a page of the same name. */
  listings: string[];
  /**
   * What the plugins indexed. Absent when no plugin has a build hook. Facts
   * must be JSON, since this is stored between builds.
   */
  plugins?: { fingerprint: string; pages: PageFacts[] };
  /** Source paths of the pages that have collection blocks. Absent when no plugin run took part. */
  collectionPages?: string[];
}

/**
 * Content hashes of one build's public files.
 * JSON-serializable. Keys are relative paths using `/`, with no leading slash.
 * Values are lowercase sha256 hex of the file bytes.
 */
export interface BuildManifest {
  files: Record<string, string>;
}

/**
 * What changed since a previous {@link BuildManifest}.
 * Publish uploads `changed`, copies `unchanged` from the previous snapshot,
 * and deletes `removed`. Each list is sorted.
 */
export interface BuildDiff {
  changed: string[];
  removed: string[];
  unchanged: string[];
}

export interface BuildSiteOptions {
  /** Site source directory. Shared fragments live in `_inc/`. */
  sourceDir: string;
  /**
   * Directory that receives public files. It is replaced on success.
   * A thrown {@link SiteBuildError} leaves it unchanged.
   * It must not be the source directory or nested inside it.
   */
  outputDir: string;
  /**
   * Manifest from the previous successful build of this site.
   * When omitted, every output key is reported as changed.
   */
  previous?: BuildManifest;
  /**
   * Plugin hooks run when the source has `.flagstage/plugins.json` or a
   * plugin is on by default and has a build hook. `site` is what plugins
   * see as `ctx.site`.
   */
  plugins?: { site?: { siteId?: string; appOrigin?: string } };
}

export interface BuildResult {
  manifest: BuildManifest;
  diff: BuildDiff;
  /** Public files written to `outputDir`, including generated listing pages. */
  files: number;
  /** Output files that contained include directives. */
  stitched: number;
  index: BuildIndex;
}
