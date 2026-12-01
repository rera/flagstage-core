export type Fetched = {
  status: number;
  body: Uint8Array;
  contentType: string;
};

/** What one call to a page fetch may narrow for itself. A fetch that cannot honor it ignores it. */
export type FetchRequest = {
  /** The most to read for a response with this content type, applied before the body is read. */
  maxBytes?: (contentType: string) => number;
  /** Stops the download, and the read of its body, when it aborts. */
  signal?: AbortSignal;
};

export type PageFetch = (url: string, request?: FetchRequest) => Promise<Fetched | null>;

export type ImportCaps = {
  maxPages: number;
  maxDepth: number;
  maxAssets: number;
};

export type FidelityItem = {
  page: string;
  kind: string;
  /** Internal note. Site owners do not see this. */
  detail: string;
  /**
   * One plain sentence for a shared block left on the page.
   * Absent on other fidelity rows.
   */
  explanation?: string;
};

export type FidelityReport = {
  forms: FidelityItem[];
  plugins: FidelityItem[];
  missingAssets: string[];
  cssBackgrounds: string[];
  /**
   * Shared-looking blocks left inline. `drift` is close to a block that was
   * extracted. `near-duplicate` is a cluster with no single exact copy on
   * most pages. A miss here is a missed include; the page bytes stay.
   */
  uncertain: FidelityItem[];
  /**
   * Built pages that still post a form to the imported site.
   * Overview reads this. The detail stays off the editor.
   */
  /**
   * Content areas and widgets that plugins took over during the import.
   * One row per claim a plugin made. The full detail is in
   * `.flagstage/discovery.json`.
   */
  pluginClaims?: Array<{
    plugin: string;
    page: string;
    label?: string;
    evidence?: string;
  }>;
  legacyForms?: Array<{
    page: string;
    kind: string;
    detail: string;
  }>;
};

export type MappedForm = {
  formKey: string;
  name: string;
  page: string;
};

export type RedirectRule = {
  fromPath: string;
  toPath: string;
  source: string;
};

export type CapturedFile = {
  path: string;
  body: Uint8Array;
  contentType: string;
  /**
   * Structured data the source has for this page besides its HTML, such as a
   * WordPress post or a Contentful entry. Plugin discovery reads it. Optional.
   */
  source?: SourceData;
};

/** A page's origin record. `kind` names the shape, for example `wordpress.post`. */
export type SourceData = { kind: string; data: unknown };

export type SkippedPage = {
  path: string;
  reason: string;
};

export type ImportStats = {
  pages: number;
  assets: number;
  stage?: "discovering" | "crawling" | "rewriting";
  pagesFound?: number;
  pagesDone?: number;
  pagesProcessed?: number;
  skipped?: SkippedPage[];
};

export type ImportResult = {
  pages: CapturedFile[];
  assets: CapturedFile[];
  redirects: RedirectRule[];
  /**
   * URL paths this import publishes as pages. Stored redirects from these
   * paths are removed, so a page that returns to an old path, or takes over
   * another page's old path, is not redirected away.
   */
  pagePaths?: string[];
  forms: MappedForm[];
  report: FidelityReport;
  stats: ImportStats;
  /**
   * Addresses an importer already copied into the site, as old address and
   * site path. The asset step adds them to `.flagstage/assets.json`.
   */
  assetRewrites?: Array<{ from: string; to: string }>;
  /**
   * Hosts the importer left files on by choice, such as a CDN that resizes
   * from a URL parameter. The asset step does not copy from them.
   */
  linkedHosts?: string[];
  /**
   * Set when page and asset bytes were streamed under this prefix
   * (`files/` plus the storage path). `body` may be empty until read back.
   */
  capturePrefix?: string;
};
