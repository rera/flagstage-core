import { isUtf8 } from "node:buffer";

import {
  DISCOVERY_PATH,
  PLUGINS_PATH,
  applyPageEdits,
  detached,
  discoverPlugins,
  REDIRECT_MAP_KIND,
  parsePluginsFile,
  pluginSkillFiles,
  serializePluginsFile,
  type DiscoverPage,
  type DiscoveryReport,
  type DiscoverySampling,
  type PluginsFile
} from "@flagstage/plugins";

import type { CapturedFile, ImportResult } from "./types";
import { syncScripts } from "./sync-scripts";
import { unclaimedAreas } from "./unclaimed";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const PRIVATE = new Set(["_inc", "_templates", ".flagstage"]);

/** The importer's redirect map reaches discovery as one page that has no HTML. */
const REDIRECT_MAP_PATH = ".flagstage/redirect-map";

export type ImportDiscoveryOptions = {
  /** Id of the importer that made the result. */
  importer: string;
  sourceUrl?: string;
  siteId?: string;
  sampling?: DiscoverySampling;
  minConfidence?: number;
  /** The site's current `plugins.json`. A re-import passes it, so a person's settings are kept. */
  existing?: PluginsFile;
  /** The last `discovery.json`, so this run can name what it learned. */
  previous?: DiscoveryReport | null;
};

function isPage(path: string): boolean {
  const lower = path.toLowerCase();
  if (!lower.endsWith(".html") && !lower.endsWith(".htm")) return false;
  return !PRIVATE.has(path.split("/")[0] ?? "");
}

/** The source-agnostic page shape discovery reads. */
export function discoverPagesFrom(
  files: readonly CapturedFile[],
  sourceUrl?: string
): DiscoverPage[] {
  const pages: DiscoverPage[] = [];
  // Plugins read pages one after another, so the page last read is the only one kept decoded.
  let lastFile: CapturedFile | null = null;
  let lastHtml = "";
  const read = (file: CapturedFile): string => {
    if (lastFile !== file) {
      lastHtml = decoder.decode(file.body);
      lastFile = file;
    }
    return lastHtml;
  };
  for (const file of files) {
    if (!isPage(file.path)) continue;
    if (!isUtf8(file.body)) continue;
    let url: string | undefined;
    if (sourceUrl) {
      try {
        url = new URL(`/${file.path}`, sourceUrl).toString();
      } catch {
        url = undefined;
      }
    }
    pages.push({
      path: file.path,
      get html() {
        return read(file);
      },
      ...(url ? { url } : {}),
      ...(file.source ? { source: file.source } : {})
    });
  }
  return pages;
}

function file(path: string, text: string, contentType: string): CapturedFile {
  return { path, body: encoder.encode(text), contentType };
}

/**
 * Hand an import's pages to the plugin registry. Every registered plugin's
 * `discover` runs against the pages, overlapping claims are resolved, and the
 * accepted claims become plugin config. The returned result has:
 *
 * - the pages with claimed regions replaced by what each plugin asked for,
 * - `.flagstage/plugins.json`, the per-site enable and settings,
 * - `.flagstage/discovery.json`, what was found and what ran,
 * - the skills of the plugins that were switched on, when the site lacks them,
 * - `report.pluginClaims`, the short list the import report shows.
 *
 * It works the same for every import source. An importer only has to return
 * pages, and may attach `source` data to them.
 */
export function discoverForImport(
  result: ImportResult,
  options: ImportDiscoveryOptions
): { result: ImportResult; report: DiscoveryReport } {
  const discoverPages = discoverPagesFrom(result.pages, options.sourceUrl);
  const redirectMap: DiscoverPage[] =
    result.redirects.length > 0
      ? [
          {
            path: REDIRECT_MAP_PATH,
            html: "",
            source: { kind: REDIRECT_MAP_KIND, data: { rules: result.redirects } }
          }
        ]
      : [];
  const found = discoverPlugins({
    importer: options.importer,
    sourceUrl: options.sourceUrl,
    siteId: options.siteId,
    pages: [...discoverPages, ...redirectMap],
    sampling: options.sampling,
    minConfidence: options.minConfidence,
    existing: options.existing,
    previous: options.previous
  });
  const discovered = new Map(discoverPages.map((page) => [page.path, page]));
  const pages = result.pages.map((page) => {
    const edits = found.edits.get(page.path);
    const source = discovered.get(page.path);
    if (!edits || !source) return page;
    return { ...page, body: encoder.encode(applyPageEdits(source.html, edits)) };
  });
  const extra: CapturedFile[] = [];
  const hasConfig = Object.keys(found.config.plugins).length > 0;
  const configText = hasConfig ? serializePluginsFile(found.config) : null;
  if (configText) extra.push(file(PLUGINS_PATH, configText, "application/json"));
  extra.push(
    file(DISCOVERY_PATH, `${JSON.stringify(found.report, null, 2)}\n`, "application/json")
  );
  if (configText) {
    const have = new Set(pages.map((page) => page.path));
    for (const [path, text] of pluginSkillFiles(configText, { siteId: options.siteId })) {
      if (!have.has(path)) extra.push(file(path, text, "text/markdown; charset=utf-8"));
    }
  }
  const replaced = new Set(extra.map((item) => item.path));
  return {
    report: found.report,
    result: {
      ...result,
      pages: [...pages.filter((page) => !replaced.has(page.path)), ...extra],
      report: {
        ...result.report,
        plugins: [
          ...result.report.plugins,
          ...unclaimedAreas(discoverPages, found.claims).slice(0, 200),
          ...syncScripts(discoverPages, found.claims, options.sourceUrl)
        ],
        pluginClaims: found.report.accepted.slice(0, 200).map((claim) => ({
          plugin: claim.plugin,
          page: claim.page,
          ...(claim.label ? { label: detached(claim.label) } : {}),
          ...(claim.evidence ? { evidence: detached(claim.evidence) } : {})
        }))
      }
    }
  };
}

/**
 * Run discovery again on a stored snapshot's source files. A later re-import
 * or a plugin added after the first import calls this, so the library of
 * detectable capabilities grows without a new crawl. A plugin entry that a
 * person set stays as it is. Returns only the files that changed.
 */
export function rediscoverFiles(
  files: ReadonlyMap<string, Uint8Array>,
  options: Omit<ImportDiscoveryOptions, "existing" | "previous">
): { changes: Map<string, Uint8Array>; report: DiscoveryReport } {
  const text = (path: string): string | null => {
    const body = files.get(path);
    if (!body) return null;
    try {
      return decoder.decode(body);
    } catch {
      return null;
    }
  };
  let previous: DiscoveryReport | null = null;
  const previousText = text(DISCOVERY_PATH);
  if (previousText) {
    try {
      const parsed = JSON.parse(previousText) as DiscoveryReport;
      previous = parsed.version === 1 ? parsed : null;
    } catch {
      previous = null;
    }
  }
  const captured: CapturedFile[] = [...files].map(([path, body]) => ({
    path,
    body,
    contentType: "application/octet-stream"
  }));
  const base: ImportResult = {
    pages: captured,
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: 0, assets: 0 }
  };
  const out = discoverForImport(base, {
    ...options,
    existing: parsePluginsFile(text(PLUGINS_PATH)),
    previous
  });
  const changes = new Map<string, Uint8Array>();
  for (const page of out.result.pages) {
    const before = files.get(page.path);
    if (!before || Buffer.compare(Buffer.from(before), Buffer.from(page.body)) !== 0) {
      changes.set(page.path, page.body);
    }
  }
  return { changes, report: out.report };
}
