import {
  PluginConfigError,
  emptyPluginsFile,
  parseSettings,
  type PluginEntry,
  type PluginsFile
} from "./config";
import { listPlugins } from "./registry";
import type { Claim, DiscoverClaim, DiscoverPage, ImportHint, Plugin, Region } from "./types";

/** Scan every page up to this many. Past it, a sample is scanned first. */
export const DEFAULT_FULL_SCAN_LIMIT = 2000;
export const DEFAULT_SAMPLE_SIZE = 500;
export const DEFAULT_MIN_CONFIDENCE = 0.5;
const MAX_RECORDED = 50;

export type DiscoverySampling =
  | { mode: "all" }
  | { mode: "sample"; size: number }
  /** All pages when there are few, a sample when there are many. */
  | { mode: "auto"; limit?: number; size?: number };

export type DiscoveryOptions = {
  /** Id of the importer that made the pages. Plugins see it as `ctx.importer`. */
  importer: string;
  sourceUrl?: string;
  siteId?: string;
  pages: readonly DiscoverPage[];
  sampling?: DiscoverySampling;
  minConfidence?: number;
  /** Run only these plugins. Default is every registered plugin that has `discover`. */
  only?: readonly string[];
  /** The site's current `plugins.json`. A re-import passes it. */
  existing?: PluginsFile;
  /** The report of the run before, to name what this run learned. */
  previous?: DiscoveryReport | null;
};

export type ClaimSummary = {
  plugin: string;
  page: string;
  label?: string;
  confidence: number;
  evidence?: string;
  region: "range" | "entry" | null;
  entry?: string;
};

export type RejectedClaim = ClaimSummary & { reason: string };

export type DiscoveryReport = {
  version: 1;
  importer: string;
  pages: { total: number; scanned: number; sampled: boolean };
  /** The plugins that ran, with the version of each. */
  plugins: Record<string, string>;
  accepted: ClaimSummary[];
  rejected: RejectedClaim[];
  /** Plugins whose `discover` threw, and where. */
  failures: Array<{ plugin: string; page: string; message: string }>;
  /** Plugins left out because their config was not valid. */
  invalid: Array<{ plugin: string; message: string }>;
  /** Plugins that are new, or have a new version, since `previous`. */
  learned: string[];
  /** Plugins whose entry in `plugins.json` this run wrote. */
  configured: string[];
  /** Plugins whose entry a person set, so this run left it alone. */
  keptManual: string[];
};

/** One region of a page replaced with new text. */
export type PageEdit = { start: number; end: number; with: string };

export type DiscoveryResult = {
  report: DiscoveryReport;
  /** The merged config to store as `.flagstage/plugins.json`. */
  config: PluginsFile;
  /**
   * Page path to new HTML, for every page a claim replaced a region of. It is
   * built from `edits` on first read and holds the whole text of each of
   * those pages, so a caller with many pages reads `edits` and applies them
   * with {@link applyPageEdits} to one page at a time.
   */
  readonly replaced: Map<string, string>;
  /** The edits behind `replaced`, by page path. */
  edits: ReadonlyMap<string, readonly PageEdit[]>;
  claims: Claim[];
};

/** Find every match of a pattern in `html` as a `range` region. */
export function findRanges(
  html: string,
  pattern: RegExp
): Array<{ region: Extract<Region, { kind: "range" }>; match: RegExpExecArray }> {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const found: Array<{ region: Extract<Region, { kind: "range" }>; match: RegExpExecArray }> = [];
  const re = new RegExp(pattern.source, flags);
  for (let match = re.exec(html); match; match = re.exec(html)) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    found.push({
      region: { kind: "range", start: match.index, end: match.index + match[0].length },
      match
    });
  }
  return found;
}

/**
 * Ask every registered plugin whether pages, or regions of them, are its to
 * replace. Importers do not carry detection: they hand over their pages in
 * the shared {@link DiscoverPage} shape and call this. Site-private plugins
 * registered in the process take part like the built-in ones.
 */
export function discoverPlugins(options: DiscoveryOptions): DiscoveryResult {
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const runners = listPlugins().filter(
    (plugin) =>
      typeof plugin.hooks.discover === "function" &&
      (!options.only || options.only.includes(plugin.id))
  );
  const pages = [...options.pages].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const first = chooseSample(pages, options.sampling);
  const failures: DiscoveryReport["failures"] = [];
  const candidates: Claim[] = [];
  const scanned = new Set<string>();

  const scan = (page: DiscoverPage, plugins: Plugin[]) => {
    for (const plugin of plugins) {
      let result;
      try {
        result = plugin.hooks.discover?.(page, {
          importer: options.importer,
          sourceUrl: options.sourceUrl,
          siteId: options.siteId,
          defaults: plugin.settings.parse({}),
          existing: options.existing?.plugins[plugin.id]?.settings
        });
      } catch (error) {
        if (failures.length < MAX_RECORDED) {
          failures.push({
            plugin: plugin.id,
            page: page.path,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        continue;
      }
      const list = Array.isArray(result) ? result : result ? [result] : [];
      for (const claim of list) candidates.push({ ...claim, plugin: plugin.id, page: page.path });
    }
    scanned.add(page.path);
  };

  for (const page of first.pages) scan(page, runners);

  // A sample finds which plugins fire. A plugin that replaces regions must
  // see every page, or the pages outside the sample keep the old markup.
  if (first.sampled) {
    const replacing = new Set(
      candidates.filter((claim) => claim.replacement !== undefined).map((claim) => claim.plugin)
    );
    const rest = runners.filter((plugin) => replacing.has(plugin.id));
    if (rest.length > 0) {
      for (const page of pages) if (!scanned.has(page.path)) scan(page, rest);
    }
  }

  const byPath = new Map(pages.map((page) => [page.path, page]));
  const { accepted, rejected } = resolveClaims(candidates, byPath, minConfidence);
  const plugins = new Map(runners.map((plugin) => [plugin.id, plugin]));

  const existing = options.existing ?? emptyPluginsFile();
  const config: PluginsFile = { version: 1, plugins: { ...existing.plugins } };
  const invalid: DiscoveryReport["invalid"] = [];
  const configured: string[] = [];
  const keptManual: string[] = [];
  const dropped = new Set<string>();
  const disabled = new Set<string>();
  const declined: string[] = [];
  const groups = new Map<string, Claim[]>();
  for (const claim of accepted) {
    const list = groups.get(claim.plugin) ?? [];
    list.push(claim);
    groups.set(claim.plugin, list);
  }
  for (const [id, group] of groups) {
    const plugin = plugins.get(id);
    if (!plugin) continue;
    const hint = hintFor(plugin, group, options, pages, byPath);
    if (hint === "error") {
      invalid.push({
        plugin: id,
        message: `Plugin "${id}" could not turn its findings into settings.`
      });
      dropped.add(id);
      continue;
    }
    if (hint === "declined") {
      dropped.add(id);
      declined.push(id);
      continue;
    }
    let settings: Record<string, unknown>;
    try {
      const patch = hint.settings ?? {};
      settings = patch;
      parseSettings(plugin, patch);
    } catch (error) {
      invalid.push({
        plugin: id,
        message: error instanceof PluginConfigError ? error.message : String(error)
      });
      dropped.add(id);
      continue;
    }
    const current = existing.plugins[id];
    if (current?.source === "manual") {
      if (current.enabled === false) disabled.add(id);
      if (hint.merge === true) {
        config.plugins[id] = { ...current, settings };
        configured.push(id);
      } else {
        keptManual.push(id);
      }
      continue;
    }
    const entry: PluginEntry = { enabled: hint.enabled ?? true, settings, source: "import" };
    config.plugins[id] = entry;
    configured.push(id);
  }

  const kept = accepted.filter(
    (claim) => !dropped.has(claim.plugin) && !disabled.has(claim.plugin)
  );
  for (const claim of accepted) {
    if (!dropped.has(claim.plugin) && !disabled.has(claim.plugin)) continue;
    rejected.push({
      ...summarize(claim),
      reason: disabled.has(claim.plugin)
        ? "The plugin is turned off for this site."
        : declined.includes(claim.plugin)
          ? "The plugin declined these findings."
          : "The plugin's settings were not valid."
    });
  }

  const edits = collectEdits(kept, byPath);
  let replaced: Map<string, string> | undefined;
  const previous = options.previous?.plugins ?? {};
  const learned = runners
    .filter((plugin) => previous[plugin.id] !== plugin.version)
    .map((plugin) => plugin.id);

  return {
    report: {
      version: 1,
      importer: options.importer,
      pages: { total: pages.length, scanned: scanned.size, sampled: first.sampled },
      plugins: Object.fromEntries(runners.map((plugin) => [plugin.id, plugin.version])),
      accepted: kept.map(summarize),
      rejected: rejected.slice(0, MAX_RECORDED * 4),
      failures,
      invalid,
      learned,
      configured: configured.sort(),
      keptManual: keptManual.sort()
    },
    config,
    get replaced() {
      replaced ??= applyEdits(edits, byPath);
      return replaced;
    },
    edits,
    claims: kept
  };
}

function chooseSample(
  pages: readonly DiscoverPage[],
  sampling: DiscoverySampling = { mode: "auto" }
): { pages: DiscoverPage[]; sampled: boolean } {
  let size: number | null = null;
  if (sampling.mode === "sample") size = sampling.size;
  else if (sampling.mode === "auto") {
    const limit = sampling.limit ?? DEFAULT_FULL_SCAN_LIMIT;
    if (pages.length > limit) size = sampling.size ?? DEFAULT_SAMPLE_SIZE;
  }
  if (size === null || size >= pages.length) return { pages: [...pages], sampled: false };
  const count = Math.max(1, Math.floor(size));
  const picked = new Map<string, DiscoverPage>();
  const home = pages.find((page) => page.path === "index.html");
  if (home) picked.set(home.path, home);
  const step = pages.length / count;
  for (let i = 0; i < count && picked.size < count; i += 1) {
    const page = pages[Math.min(pages.length - 1, Math.floor(i * step))];
    if (page) picked.set(page.path, page);
  }
  return { pages: [...picked.values()], sampled: true };
}

function summarize(claim: Claim): ClaimSummary {
  const region = claim.region ?? null;
  return {
    plugin: claim.plugin,
    page: claim.page,
    ...(claim.label ? { label: claim.label } : {}),
    confidence: claim.confidence,
    ...(claim.evidence ? { evidence: claim.evidence } : {}),
    region: region ? region.kind : null,
    ...(region?.kind === "entry" ? { entry: region.id } : {})
  };
}

function overlaps(a: Region, b: Region): boolean {
  if (a.kind === "range" && b.kind === "range") return a.start < b.end && b.start < a.end;
  if (a.kind === "entry" && b.kind === "entry") {
    return a.id === b.id && (a.field === undefined || b.field === undefined || a.field === b.field);
  }
  return false;
}

function validate(claim: DiscoverClaim, page: DiscoverPage | undefined): string | null {
  if (!Number.isFinite(claim.confidence) || claim.confidence < 0 || claim.confidence > 1) {
    return "Confidence must be a number from 0 to 1.";
  }
  const region = claim.region;
  if (region?.kind === "range") {
    if (!page) return "The page is not part of this import.";
    if (
      !Number.isInteger(region.start) ||
      !Number.isInteger(region.end) ||
      region.start < 0 ||
      region.end <= region.start ||
      region.end > page.html.length
    ) {
      return "The region is outside the page.";
    }
  }
  if (claim.replacement !== undefined && region?.kind !== "range") {
    return "A replacement needs a range region.";
  }
  return null;
}

/**
 * Drop claims below the confidence floor or with a bad shape. Where regions on
 * one page overlap, the claim of the plugin with the higher `priority` wins,
 * then the higher confidence, then the plugin id in alphabetical order.
 * Claims without a region, or in different places, all stand.
 */
function resolveClaims(
  candidates: readonly Claim[],
  pages: Map<string, DiscoverPage>,
  minConfidence: number
): { accepted: Claim[]; rejected: RejectedClaim[] } {
  const priorities = new Map(listPlugins().map((plugin) => [plugin.id, plugin.priority]));
  const rejected: RejectedClaim[] = [];
  const valid: Claim[] = [];
  for (const claim of candidates) {
    const problem = validate(claim, pages.get(claim.page));
    if (problem) {
      rejected.push({ ...summarize(claim), reason: problem });
    } else if (claim.confidence < minConfidence) {
      rejected.push({ ...summarize(claim), reason: `Confidence is below ${minConfidence}.` });
    } else {
      valid.push(claim);
    }
  }
  const ordered = [...valid].sort(
    (a, b) =>
      (priorities.get(b.plugin) ?? 0) - (priorities.get(a.plugin) ?? 0) ||
      b.confidence - a.confidence ||
      a.plugin.localeCompare(b.plugin) ||
      a.page.localeCompare(b.page)
  );
  const accepted: Claim[] = [];
  const byPage = new Map<string, Claim[]>();
  for (const claim of ordered) {
    const region = claim.region;
    const taken = byPage.get(claim.page) ?? [];
    const rival = region
      ? taken.find((other) => other.region && overlaps(region, other.region))
      : undefined;
    if (rival) {
      rejected.push({
        ...summarize(claim),
        reason: `Overlaps a claim by ${rival.plugin}${rival.label ? ` (${rival.label})` : ""}.`
      });
      continue;
    }
    accepted.push(claim);
    taken.push(claim);
    byPage.set(claim.page, taken);
  }
  accepted.sort((a, b) => a.page.localeCompare(b.page) || b.confidence - a.confidence);
  return { accepted, rejected };
}

function hintFor(
  plugin: Plugin,
  claims: Claim[],
  options: DiscoveryOptions,
  pages: readonly DiscoverPage[],
  byPath: Map<string, DiscoverPage>
): ImportHint | "error" | "declined" {
  const ordered = [...claims].sort((a, b) => b.confidence - a.confidence);
  const hook = plugin.hooks.importHints;
  if (!hook) {
    const settings: Record<string, unknown> = {};
    for (const claim of ordered) {
      for (const [key, value] of Object.entries(claim.config ?? {})) {
        if (!(key in settings)) settings[key] = value;
      }
    }
    return { enabled: true, settings };
  }
  try {
    return (
      hook(ordered, {
        importer: options.importer,
        sourceUrl: options.sourceUrl,
        siteId: options.siteId,
        defaults: plugin.settings.parse({}),
        paths: pages.map((page) => page.path),
        readPage: (path) => byPath.get(path)?.html ?? null,
        existing: options.existing?.plugins[plugin.id]?.settings,
        existingSource: options.existing?.plugins[plugin.id]?.source
      }) ?? "declined"
    );
  } catch {
    return "error";
  }
}

function collectEdits(
  claims: readonly Claim[],
  pages: Map<string, DiscoverPage>
): Map<string, PageEdit[]> {
  const perPage = new Map<string, PageEdit[]>();
  for (const claim of claims) {
    if (claim.replacement === undefined || claim.region?.kind !== "range") continue;
    if (!pages.has(claim.page)) continue;
    const list = perPage.get(claim.page) ?? [];
    list.push({ start: claim.region.start, end: claim.region.end, with: claim.replacement });
    perPage.set(claim.page, list);
  }
  return perPage;
}

function applyEdits(
  edits: ReadonlyMap<string, readonly PageEdit[]>,
  pages: Map<string, DiscoverPage>
): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, list] of edits) {
    const page = pages.get(path);
    if (page) out.set(path, applyPageEdits(page.html, list));
  }
  return out;
}

/** `html` with each edit's region replaced. Edits are applied from the end, so their offsets stay valid. */
export function applyPageEdits(html: string, edits: readonly PageEdit[]): string {
  let out = html;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, edit.start)}${edit.with}${out.slice(edit.end)}`;
  }
  return out;
}
