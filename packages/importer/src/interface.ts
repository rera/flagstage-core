import type { BlobStore } from "@flagstage/storage";

import type { MediaScanner } from "./media";
import type { ImportCaps, ImportResult, PageFetch, SkippedPage } from "./types";

/** What the crawl is doing. The import row stores this for the progress UI. */
export type ImportStage = "discovering" | "crawling" | "rewriting";

export type ImportProgress = {
  stage?: ImportStage;
  pagesFound: number;
  /** Pages finished. The current progress UI reads this field. */
  pagesDone: number;
  /** Pages finished. Same count as `pagesDone`; the progress UI can read this name. */
  pagesProcessed?: number;
  skipped: SkippedPage[];
};

/** Reads one file from the previous import's source tree, by its snapshot path. Null when there is none. */
export type PreviousSource = ((path: string) => Promise<Uint8Array | null>) & {
  ref?: (path: string) => Promise<import("@flagstage/storage").SourceFileRef | undefined>;
};

export type ImportOptions = {
  sourceUrl: string;
  appOrigin: string;
  siteId: string;
  caps: ImportCaps;
  /**
   * Pages to import, as absolute URLs or same-origin paths.
   * When set, sitemap discovery and link following are not used.
   */
  urls?: readonly string[];
  /** Stream each captured file here instead of keeping every body on the result. */
  store?: BlobStore;
  /** Key prefix for streamed files and progress segments. Resume reads this prefix. */
  capturePrefix?: string;
  fetchPage?: PageFetch;
  /**
   * Reads the pages the crawl imports, in place of `fetchPage`. A browser that
   * runs each page's scripts goes here. `fetchPage` still reads `robots.txt`,
   * sitemaps, assets, and anything an importer asks a site's API.
   */
  renderPage?: PageFetch;
  /** Workers for one crawl. Clamped to 1–20. Defaults to 6. */
  concurrency?: number;
  /**
   * Milliseconds between two requests to the imported site, across all of the
   * crawl's workers. Defaults to 200, so a crawl makes at most 5 requests a
   * second however many workers it has. Zero turns the pacing off.
   */
  hostIntervalMs?: number;
  /**
   * Gets each page and stylesheet the crawl captures, right after it is read.
   * Media on other hosts is downloaded then, while a signed address is still
   * good, and the asset step reuses the files. Optional: without it the asset
   * step downloads everything after the crawl.
   */
  media?: MediaScanner;
  /**
   * Settings for this importer, from `import_run.options.config`. Each importer
   * validates its own shape. Never put a secret here.
   */
  config?: unknown;
  /** Secrets for this run by name, decrypted in memory. Never log or persist them. */
  secrets?: Readonly<Record<string, string>>;
  /** Files from the site's latest snapshot. Set when this run re-imports into an existing site. */
  previous?: PreviousSource;
  onProgress?: (progress: ImportProgress) => Promise<void> | void;
};

/** A detector's answer for one URL. `null` means this importer does not recognize it. */
export type ImporterMatch = {
  match: boolean;
  confidence: number;
  evidence: string;
};

export type Importer = {
  id: string;
  label: string;
  detect(url: string, fetchPage: PageFetch): Promise<ImporterMatch | null> | ImporterMatch | null;
  run(options: ImportOptions): Promise<ImportResult>;
};

/** The importer chosen for a URL. */
export type ImporterChoice = {
  id: string;
  label: string;
  confidence: number;
  evidence: string;
};
