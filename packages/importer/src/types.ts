/**
 * A request a page made to its own origin while it rendered, other than the
 * page itself. `via` is why it counts: the browser's own label (`fetch`,
 * `xhr`), a JSON response, or an API-looking path. The path has no query, which
 * can carry tokens.
 */
export type RuntimeRequest = {
  method: string;
  path: string;
  via: "fetch" | "xhr" | "json" | "api-path";
};

/**
 * How one page was read. `rendered: false` is a page read without running its
 * scripts because the browser could not render it; `reason` says why.
 */
export type PageRendering =
  | { rendered: true; requests: RuntimeRequest[]; requestsOmitted?: number }
  | { rendered: false; reason: string };

export type Fetched = {
  status: number;
  body: Uint8Array;
  contentType: string;
  /** Set by a fetch that renders pages. Absent when the page was read as the server sent it. */
  rendering?: PageRendering;
};

/** What one call to a page fetch may narrow for itself. A fetch that cannot honor it ignores it. */
export type FetchRequest = {
  stream?: import("@flagstage/core").PublicRequest["stream"];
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

/** A request path from the import's pages, listed once however many pages made it. */
export type RuntimeRequestSummary = RuntimeRequest & {
  /** Pages that made this request. */
  pages: number;
  /** A few of those pages, to look at. */
  samplePages: string[];
};

/**
 * How pages were read, when a browser rendered them. Absent when none was
 * asked to. Reporting only: the data these requests return is not captured.
 * Every list is bounded, because this is stored whole on the import row; the
 * counts stay exact.
 */
export type RenderReport = {
  /** Pages the browser rendered with their scripts. */
  rendered: number;
  /** Pages read without scripts because rendering failed. Exact; `unrenderedPages` may list fewer. */
  unrendered: number;
  unrenderedPages: Array<{ path: string; reason: string }>;
  /** Pages that asked their own origin for data at runtime, so they depend on live data. */
  pagesWithRuntimeRequests: number;
  /** Each distinct request, with how many pages made it. Limited to the most common first-seen paths. */
  runtimeRequests: RuntimeRequestSummary[];
  /** Requests left out of `runtimeRequests` because the list was full or a page made too many, counted once per page. */
  runtimeRequestsOmitted?: number;
};

export type FidelityReport = {
  /**
   * Pages read without running their scripts because the browser could not
   * render them, so content a script adds is missing. Absent unless a browser
   * was used. `total` counts every such page.
   */
  unrendered?: { total: number; pages: FidelityItem[] };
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
  /** A captured object replaces body for assets that need no text transformation. */
  stored?: import("@flagstage/storage").SourceEntry & {
    key: string;
    width?: number;
    height?: number;
  };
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
  render?: RenderReport;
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
