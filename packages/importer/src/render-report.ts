import type { PageRendering, RenderReport, RuntimeRequest, RuntimeRequestSummary } from "./types";

/** Longest path or reason kept. A longer one is cut. */
export const MAX_REPORT_TEXT_LENGTH = 512;
/** Unrendered pages listed by name. The total keeps counting. */
export const MAX_UNRENDERED_LISTED = 500;
/** Distinct request paths kept. */
export const MAX_REQUEST_PATHS = 200;
const MAX_SAMPLE_PAGES = 3;

/**
 * What the crawl keeps of how its pages were read. It lives in `progress.json`,
 * which is rewritten every few pages, and becomes `import_run.stats`, so its
 * size is bounded however many pages there are: counts stay exact and the lists
 * stop growing at the limits above.
 */
export type RenderTally = {
  rendered: number;
  unrendered: number;
  unrenderedPages: Array<{ path: string; reason: string }>;
  pagesWithRuntimeRequests: number;
  runtimeRequests: RuntimeRequestSummary[];
  runtimeRequestsOmitted: number;
};

export function emptyRenderTally(): RenderTally {
  return {
    rendered: 0,
    unrendered: 0,
    unrenderedPages: [],
    pagesWithRuntimeRequests: 0,
    runtimeRequests: [],
    runtimeRequestsOmitted: 0
  };
}

const clip = (text: string) => text.slice(0, MAX_REPORT_TEXT_LENGTH);

/** Adds one captured page. Call it once per page. */
export function addRendering(tally: RenderTally, page: string, rendering: PageRendering): void {
  if (!rendering.rendered) {
    tally.unrendered += 1;
    if (tally.unrenderedPages.length < MAX_UNRENDERED_LISTED) {
      tally.unrenderedPages.push({ path: clip(page), reason: clip(rendering.reason) });
    }
    return;
  }
  tally.rendered += 1;
  const omitted = rendering.requestsOmitted ?? 0;
  if (rendering.requests.length === 0 && omitted === 0) return;
  tally.pagesWithRuntimeRequests += 1;
  let leftOut = omitted;
  for (const request of rendering.requests) {
    const existing = tally.runtimeRequests.find(
      (item) => item.method === request.method && item.path === request.path
    );
    if (existing) {
      existing.pages += 1;
      if (existing.samplePages.length < MAX_SAMPLE_PAGES) existing.samplePages.push(clip(page));
    } else if (tally.runtimeRequests.length < MAX_REQUEST_PATHS) {
      tally.runtimeRequests.push({ ...request, pages: 1, samplePages: [clip(page)] });
    } else {
      leftOut += 1;
    }
  }
  if (leftOut > 0) tally.runtimeRequestsOmitted += 1;
}

/** The report for the import row, or undefined when no page was read by a browser. */
export function renderReport(tally: RenderTally): RenderReport | undefined {
  if (tally.rendered + tally.unrendered === 0) return undefined;
  const byPath = (left: { path: string }, right: { path: string }) =>
    left.path.localeCompare(right.path);
  return {
    rendered: tally.rendered,
    unrendered: tally.unrendered,
    unrenderedPages: [...tally.unrenderedPages].sort(byPath),
    pagesWithRuntimeRequests: tally.pagesWithRuntimeRequests,
    runtimeRequests: [...tally.runtimeRequests].sort(
      (left, right) => right.pages - left.pages || byPath(left, right)
    ),
    ...(tally.runtimeRequestsOmitted > 0
      ? { runtimeRequestsOmitted: tally.runtimeRequestsOmitted }
      : {})
  };
}

const VIA = new Set<RuntimeRequest["via"]>(["fetch", "xhr", "json", "api-path"]);

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** Reads a tally back from `progress.json`, dropping anything that is not the right shape. */
export function readRenderTally(value: unknown): RenderTally {
  const tally = emptyRenderTally();
  if (!value || typeof value !== "object") return tally;
  const raw = value as Record<string, unknown>;
  tally.rendered = count(raw.rendered);
  tally.unrendered = count(raw.unrendered);
  tally.pagesWithRuntimeRequests = count(raw.pagesWithRuntimeRequests);
  tally.runtimeRequestsOmitted = count(raw.runtimeRequestsOmitted);
  if (Array.isArray(raw.unrenderedPages)) {
    for (const item of raw.unrenderedPages.slice(0, MAX_UNRENDERED_LISTED)) {
      const entry = item as { path?: unknown; reason?: unknown } | null;
      if (typeof entry?.path === "string" && typeof entry.reason === "string") {
        tally.unrenderedPages.push({ path: clip(entry.path), reason: clip(entry.reason) });
      }
    }
  }
  if (Array.isArray(raw.runtimeRequests)) {
    for (const item of raw.runtimeRequests.slice(0, MAX_REQUEST_PATHS)) {
      const entry = item as Partial<RuntimeRequestSummary> | null;
      if (
        typeof entry?.method === "string" &&
        typeof entry.path === "string" &&
        entry.via &&
        VIA.has(entry.via) &&
        Array.isArray(entry.samplePages)
      ) {
        tally.runtimeRequests.push({
          method: entry.method,
          path: clip(entry.path),
          via: entry.via,
          pages: count(entry.pages),
          samplePages: entry.samplePages
            .filter((page): page is string => typeof page === "string")
            .slice(0, MAX_SAMPLE_PAGES)
            .map(clip)
        });
      }
    }
  }
  return tally;
}
