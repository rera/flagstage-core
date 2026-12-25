import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";

import { bedrockListingDecide } from "@flagstage/ai";
import { effectiveHostIntervalMs, emitFailure, failureLogger } from "@flagstage/config";
import { getImporterSettings } from "@flagstage/core";
import type { Database } from "@flagstage/db";
import { importRun, site, snapshot } from "@flagstage/db";
import { ensurePlugins, sharpEncoder } from "@flagstage/publish";
import { serializeBaselineParts, BASELINE_PARTS_PREFIX } from "@flagstage/sitebuild";
import {
  DISCOVERY_PATH,
  IMAGES_PLUGIN_ID,
  PLUGINS_PATH,
  parsePluginsFile,
  type DiscoveryReport,
  type DiscoverySampling,
  type PluginsFile
} from "@flagstage/plugins";
import { importPrefix, openStream, openSource, type BlobStore } from "@flagstage/storage";

import { addInventoryBaseline, inventoryOriginals, type OriginalInventory } from "./baseline";
import { rehostAssets, type RehostOutcome } from "./assets";
import { readImportCaps, type CapOverrides } from "./caps";
import {
  describeTransfer,
  deleteCapture,
  hydrateCaptured,
  readCapturedText,
  stageText
} from "./capture";
import { discoverForImport } from "./discovery";
import { explainUncertainBlocks } from "./explain";
import { extractSharedBlocks } from "./extract";
import { mapSiteMetas } from "./site-metas";
import { IMPORT_HTML_STEPS, runHtmlSteps } from "./html-steps";
import { defaultFetch, defaultMediaFetch } from "./fetch-page";
import { MediaDownloads, normalizeHosts } from "./media";
import { openRenderer, type RenderOptions, type Renderer } from "./render";
import { scaffoldSite } from "./templates";
import { storeImport } from "./persist";
import { RunSupersededError, trackRunProgress } from "./run-progress";
import { isSealed, openSecret } from "./secrets";
import { detectImporter, getImporter } from "./registry";
import type { PreviousSource } from "./interface";
import type { ImportCaps, ImportResult, PageFetch } from "./types";

type RowOptions = {
  source: string;
  config: unknown;
  sealed: Record<string, string>;
  /** `options.assets.hosts`: other hosts whose files this import copies into the site. */
  assetHosts: string[];
  /** `options.assets.skipHosts`: hosts this import copies nothing from. */
  assetSkipHosts: string[];
  /**
   * `options.captureRun`: the run whose capture this one continues. A retry sets
   * it, so the new run picks up the pages and files the failed one stored.
   */
  captureRun?: string;
};

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

async function readRowOptions(db: Database, importRunId: string): Promise<RowOptions> {
  const empty: RowOptions = {
    source: "",
    config: undefined,
    sealed: {},
    assetHosts: [],
    assetSkipHosts: []
  };
  const rows = await db
    .select({ options: importRun.options })
    .from(importRun)
    .where(eq(importRun.id, importRunId))
    .limit(1);
  let options: unknown = rows[0]?.options;
  if (typeof options === "string") {
    try {
      options = JSON.parse(options) as unknown;
    } catch {
      return empty;
    }
  }
  if (!options || typeof options !== "object" || Array.isArray(options)) return empty;
  const record = options as {
    source?: unknown;
    config?: unknown;
    secrets?: unknown;
    assets?: { hosts?: unknown; skipHosts?: unknown };
    captureRun?: unknown;
  };
  const sealed: Record<string, string> = {};
  if (record.secrets && typeof record.secrets === "object" && !Array.isArray(record.secrets)) {
    for (const [name, value] of Object.entries(record.secrets)) {
      if (isSealed(value)) sealed[name] = value;
    }
  }
  return {
    source: typeof record.source === "string" ? record.source.trim() : "",
    config: record.config,
    sealed,
    assetHosts: strings(record.assets?.hosts),
    assetSkipHosts: strings(record.assets?.skipHosts),
    ...(typeof record.captureRun === "string" && record.captureRun
      ? { captureRun: record.captureRun }
      : {})
  };
}

/**
 * Removes sealed secrets from the import row. Called once they are opened, so
 * a worker that is killed mid-run does not leave them behind, and again if the
 * run fails before that.
 */
async function scrubSecrets(db: Database, importRunId: string): Promise<void> {
  const rows = await db
    .select({ options: importRun.options })
    .from(importRun)
    .where(eq(importRun.id, importRunId))
    .limit(1);
  const options = rows[0]?.options;
  if (!options || typeof options !== "object" || Array.isArray(options)) return;
  if (!("secrets" in options)) return;
  const { secrets: _removed, ...rest } = options as Record<string, unknown>;
  await db.update(importRun).set({ options: rest }).where(eq(importRun.id, importRunId));
}

/** Files from the site's latest snapshot, for an importer that re-imports into an existing site. */
async function previousSourceFor(
  db: Database,
  store: BlobStore,
  siteId: string
): Promise<PreviousSource | undefined> {
  const rows = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  const snapshotId = rows[0]?.draftSnapshotId ?? rows[0]?.currentSnapshotId;
  if (!snapshotId) return undefined;
  const found = await db.select().from(snapshot).where(eq(snapshot.id, snapshotId)).limit(1);
  const prefix = found[0]?.storagePrefix;
  if (!prefix) return undefined;
  let source: ReturnType<typeof openSource> | undefined;
  const previous: PreviousSource = async (path) => {
    source ??= openSource(store, prefix);
    const object = await (await source).get(path);
    return object ? object.body : null;
  };
  previous.ref = async (path) => {
    const ref = (await (source ??= openSource(store, prefix))).refs.get(path);
    if (!ref || ref.hash) return ref;
    const object = await openStream(store, ref.key);
    return object ? { ...ref, ...(await describeTransfer(ref.key, object.body)) } : undefined;
  };
  return previous;
}

/**
 * What the site's Images plugin settings say about copying. `rehostHosts` are
 * hosts to copy every file from. `skipHosts` are hosts to copy nothing from, and
 * so are the `providers`, whose images stay where they are and get a `srcset`
 * from a width parameter, unless the site also names them in `rehostHosts`.
 */
function configuredAssetHosts(existing: PluginsFile | undefined): {
  hosts: string[];
  skipHosts: string[];
} {
  const entry = existing?.plugins[IMAGES_PLUGIN_ID];
  if (entry?.enabled === false) return { hosts: [], skipHosts: [] };
  const settings = entry?.settings as
    { rehostHosts?: unknown; skipHosts?: unknown; providers?: unknown } | undefined;
  const hosts = strings(settings?.rehostHosts);
  const named = new Set(normalizeHosts(hosts));
  const providers = (Array.isArray(settings?.providers) ? settings.providers : [])
    .map((provider) => (provider as { host?: unknown } | null)?.host)
    .filter((host): host is string => typeof host === "string")
    .filter((host) => !named.has(normalizeHosts([host])[0] ?? ""));
  return { hosts, skipHosts: [...strings(settings?.skipHosts), ...providers] };
}

type DiscoveryRunOptions = { sampling?: DiscoverySampling; minConfidence?: number };

/** Per-run discovery options live in `import_run.options.discovery`, so no schema change is needed. */
async function discoveryOptions(db: Database, importRunId: string): Promise<DiscoveryRunOptions> {
  const rows = await db
    .select({ options: importRun.options })
    .from(importRun)
    .where(eq(importRun.id, importRunId))
    .limit(1);
  let options: unknown = rows[0]?.options;
  if (typeof options === "string") {
    try {
      options = JSON.parse(options) as unknown;
    } catch {
      return {};
    }
  }
  const raw = (options as { discovery?: { sample?: unknown; minConfidence?: unknown } } | null)
    ?.discovery;
  if (!raw || typeof raw !== "object") return {};
  const out: DiscoveryRunOptions = {};
  if (typeof raw.sample === "number" && raw.sample > 0) {
    out.sampling = { mode: "sample", size: Math.floor(raw.sample) };
  } else if (raw.sample === "all") out.sampling = { mode: "all" };
  if (typeof raw.minConfidence === "number") out.minConfidence = raw.minConfidence;
  return out;
}

async function notify(db: Database, siteId: string) {
  try {
    await db.execute(sql`select pg_notify('flagstage_chat', ${siteId})`);
  } catch {
    // The site page also polls.
  }
}

async function priorDiscovery(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
}): Promise<{ existing?: PluginsFile; previous?: DiscoveryReport }> {
  const read = await previousSourceFor(input.db, input.store, input.siteId);
  if (!read) return {};
  const [plugins, discovery] = await Promise.all([read(PLUGINS_PATH), read(DISCOVERY_PATH)]);
  let previous: DiscoveryReport | undefined;
  if (discovery) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(discovery)) as DiscoveryReport;
      if (parsed.version === 1) previous = parsed;
    } catch {
      previous = undefined;
    }
  }
  return {
    ...(plugins ? { existing: parsePluginsFile(new TextDecoder().decode(plugins)) } : {}),
    ...(previous ? { previous } : {})
  };
}

/**
 * Removes the captured files of the site's earlier failed runs, other than the
 * one this run continues. A retry replaces a failed run, so what that run left
 * is no longer needed. Never throws: a leftover file is not worth failing an
 * import for.
 */
async function clearSupersededCaptures(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  importRunId: string;
  keep: string;
}): Promise<void> {
  try {
    const failed = await input.db
      .select({ id: importRun.id })
      .from(importRun)
      .where(
        and(
          eq(importRun.siteId, input.siteId),
          eq(importRun.status, "failed"),
          ne(importRun.id, input.importRunId)
        )
      );
    for (const run of failed) {
      if (run.id !== input.keep) await deleteCapture(input.store, importPrefix(run.id));
    }
  } catch {
    // The files stay until the site is deleted.
  }
}

/**
 * The import as it moves through the stages that rewrite it. Each stage takes
 * the result and puts the next one back, so the result a stage started from
 * can be collected once its replacement exists. Holding every stage's output
 * until the run ends keeps a copy of every page and file for each of them.
 */
class Stages {
  private held: ImportResult | null;

  constructor(result: ImportResult) {
    this.held = result;
  }

  read<T>(look: (result: ImportResult) => T): T {
    return look(this.current());
  }

  async advance(stage: (result: ImportResult) => ImportResult | Promise<ImportResult>) {
    const input = this.current();
    this.held = null;
    this.held = await stage(input);
  }

  take(): ImportResult {
    const result = this.current();
    this.held = null;
    return result;
  }

  private current(): ImportResult {
    if (!this.held) throw new Error("The import result is not available.");
    return this.held;
  }
}

export async function runImport(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  importRunId: string;
  sourceUrl: string;
  appOrigin: string;
  /** Page and asset caps are read from platform settings. Depth is per run. */
  caps: Pick<ImportCaps, "maxDepth"> & Partial<ImportCaps>;
  /**
   * Page and asset caps for this run, ahead of the platform settings. The
   * caller has already put its sources in order, such as a CLI flag over an
   * environment variable. Each must be a whole number within the platform
   * bounds.
   */
  capOverrides?: CapOverrides;
  /**
   * How pages are read. Without it, and without `renderPage`, pages are read
   * with `fetchPage` and no script runs. The CLI, the worker, and the web
   * process pass the configured mode, which is `browser` unless set otherwise.
   */
  render?: RenderOptions;
  /** Where the caps and rendering notes go. Defaults to the import logger on stdout. */
  log?: ReturnType<typeof failureLogger>;
  /** Reads the pages the crawl imports, in place of `render`. The caller owns it and closes it. */
  renderPage?: PageFetch;
  /** Same-origin pages to import. When set, the public crawler does not discover further pages. */
  urls?: readonly string[];
  source?: string;
  /** Importer settings. Overrides `options.config` on the import row. Never put a secret here. */
  config?: unknown;
  /** Secrets for this run, in the clear. Overrides sealed secrets on the import row. Held in memory only. */
  secrets?: Record<string, string>;
  /** Key used to open sealed secrets on the import row. Defaults to `BETTER_AUTH_SECRET`. */
  secretKey?: string;
  /**
   * The site's plugin config from an earlier import. A re-import passes it, so
   * settings a person chose are kept.
   */
  existingPlugins?: PluginsFile | string | null;
  fetchPage?: PageFetch;
  /** Milliseconds between two requests to the imported site. Overrides the Admin importer setting. See `ImportOptions`. */
  hostIntervalMs?: number;
  /** Bedrock region for the decision model. The model id is not read from the environment. */
  region?: string;
}): Promise<{ snapshotId?: string }> {
  const log = input.log ?? failureLogger("import");
  let renderer: Renderer | undefined;
  const staging = importPrefix(input.importRunId) + "media/" + randomUUID() + "/";
  let media: MediaDownloads | undefined;
  const started = await input.db
    .update(importRun)
    .set({ status: "running", updatedAt: new Date() })
    .where(and(eq(importRun.id, input.importRunId), eq(importRun.status, "queued")))
    .returning({ id: importRun.id });
  if (started.length === 0) {
    log.warn(
      { importRunId: input.importRunId, siteId: input.siteId },
      "import not started: the run is no longer queued"
    );
    return {};
  }
  const progress = trackRunProgress({
    db: input.db,
    importRunId: input.importRunId,
    siteId: input.siteId,
    warn: (error) =>
      log.warn({ err: error, importRunId: input.importRunId }, "could not record import progress")
  });
  let clearing: Promise<void> = Promise.resolve();
  try {
    await ensurePlugins();
    const settings = await getImporterSettings(input.db);
    const fetchPage = input.fetchPage ?? defaultFetch;
    const caps = await readImportCaps(input.db, input.caps.maxDepth, input.capOverrides);
    const hostIntervalMs = input.hostIntervalMs ?? effectiveHostIntervalMs(settings);
    log.info(
      {
        importRunId: input.importRunId,
        maxPages: caps.maxPages,
        maxAssets: caps.maxAssets,
        maxDepth: caps.maxDepth,
        hostIntervalMs,
        hostIntervalFrom: input.hostIntervalMs === undefined ? "settings" : "override",
        capsFrom: {
          maxPages: input.capOverrides?.maxPages === undefined ? "settings" : "override",
          maxAssets: input.capOverrides?.maxAssets === undefined ? "settings" : "override"
        },
        render: input.renderPage ? "custom" : (input.render?.mode ?? "http")
      },
      "import caps"
    );
    if (!input.renderPage && input.render) {
      renderer = await openRenderer({ ...input.render, log: input.render.log ?? log });
    }
    const renderPage = input.renderPage ?? renderer?.renderPage;
    const row = await readRowOptions(input.db, input.importRunId);
    const captureRun = row.captureRun ?? input.importRunId;
    const capturePrefix = importPrefix(captureRun);
    clearing = clearSupersededCaptures({
      db: input.db,
      store: input.store,
      siteId: input.siteId,
      importRunId: input.importRunId,
      keep: captureRun
    });
    const requested = input.source?.trim() || row.source;
    const secrets: Record<string, string> = { ...input.secrets };
    for (const [name, sealed] of Object.entries(row.sealed)) {
      if (secrets[name] !== undefined) continue;
      secrets[name] = openSecret(sealed, input.secretKey ?? process.env.BETTER_AUTH_SECRET ?? "");
    }
    if (Object.keys(row.sealed).length > 0) await scrubSecrets(input.db, input.importRunId);
    const sourceName = requested
      ? requested
      : (await detectImporter(input.sourceUrl, fetchPage)).id;
    if (settings.disabledImporters.includes(sourceName)) {
      throw new Error(`The ${sourceName} importer is turned off.`);
    }
    const importer = getImporter(sourceName);
    const prior = await priorDiscovery(input);
    const existing =
      input.existingPlugins === undefined
        ? prior.existing
        : typeof input.existingPlugins === "string"
          ? parsePluginsFile(input.existingPlugins)
          : (input.existingPlugins ?? undefined);
    const previous = await previousSourceFor(input.db, input.store, input.siteId);
    const configured = configuredAssetHosts(existing);
    const mediaOptions = {
      destination: { store: input.store, prefix: staging },
      sourceUrl: input.sourceUrl,
      hosts: [...row.assetHosts, ...configured.hosts],
      skipHosts: [...row.assetSkipHosts, ...configured.skipHosts],
      fetchPage: input.fetchPage ?? defaultMediaFetch,
      maxAssets: caps.maxAssets,
      ...(previous ? { previous } : {})
    };
    const downloads = new MediaDownloads(mediaOptions);
    media = downloads;
    let rehosted: RehostOutcome | undefined = await rehostAssets(
      await hydrateCaptured(
        input.store,
        await importer.run({
          fetchPage,
          media: downloads,
          ...(renderPage ? { renderPage } : {}),
          ...(renderer?.crawlConcurrency ? { concurrency: renderer.crawlConcurrency } : {}),
          hostIntervalMs,
          sourceUrl: input.sourceUrl,
          appOrigin: input.appOrigin,
          siteId: input.siteId,
          caps,
          urls: input.urls,
          config: input.config ?? row.config,
          secrets,
          previous,
          store: input.store,
          capturePrefix,
          onProgress: (update) => progress.report(update)
        })
      ),
      { ...mediaOptions, media: downloads }
    );
    await downloads.close();
    const assetMap = rehosted.map;
    const deferred = rehosted.result.pages.filter((file) => file.stored);
    const stages = new Stages({
      ...rehosted.result,
      pages: rehosted.result.pages.filter((file) => !file.stored)
    });
    rehosted = undefined;
    // The baseline compares the finished site with the pages as they were
    // here, so what it needs of them is kept in place of the pages.
    let originals: OriginalInventory | undefined = stages.read((imported) =>
      inventoryOriginals(imported.pages)
    );
    const discovery = await discoveryOptions(input.db, input.importRunId);
    await stages.advance(
      (imported) =>
        discoverForImport(imported, {
          importer: sourceName,
          sourceUrl: input.sourceUrl,
          siteId: input.siteId,
          existing,
          previous: prior.previous,
          ...discovery
        }).result
    );
    await stages.advance(mapSiteMetas);
    await stages.advance(extractSharedBlocks);
    const canMakeVariants = (await sharpEncoder()) !== null;
    await stages.advance((extracted) =>
      runHtmlSteps(
        extracted,
        { sourceUrl: input.sourceUrl, assets: assetMap, canMakeVariants },
        IMPORT_HTML_STEPS
      )
    );
    await stages.advance((rewritten) =>
      scaffoldSite(rewritten, {
        decide: bedrockListingDecide({
          region: input.region ?? "",
          settings
        }),
        confidenceThreshold: settings.decisionConfidenceThreshold
      })
    );
    await stages.advance(async (scaffolded) => {
      const inventory = originals;
      originals = undefined;
      if (!inventory) throw new Error("The imported pages were not inventoried.");
      return addInventoryBaseline(
        await explainUncertainBlocks(scaffolded, {
          region: input.region ?? "",
          settings
        }),
        inventory
      );
    });
    // Keep the cross-page analysis bounded. Apply page-local rewrites and
    // inventory every remaining page directly from its captured object.
    if (deferred.length)
      await stages.advance(async (result) => {
        const shared = result.pages.filter(
          (file) => file.path === PLUGINS_PATH || file.path.startsWith("_inc/")
        );
        const pages = [...result.pages];
        const paths = new Set(pages.map((file) => file.path));
        for (const file of deferred) {
          if (paths.has(file.path)) throw new Error("Duplicate imported path: " + file.path);
          if (!/\.html?$/i.test(file.path) || file.path.startsWith(".flagstage/")) {
            pages.push(file);
            continue;
          }
          const page = await readCapturedText(input.store, file);
          const inventory = inventoryOriginals([page]);
          if (inventory.length)
            pages.push(
              await stageText(mediaOptions.destination, {
                path: BASELINE_PARTS_PREFIX + pages.length + ".json",
                contentType: "application/json",
                body: serializeBaselineParts(inventory, [])
              })
            );
          const rewritten = runHtmlSteps(
            { ...result, pages: [page, ...shared] },
            { sourceUrl: input.sourceUrl, assets: assetMap, canMakeVariants },
            IMPORT_HTML_STEPS
          ).pages[0];
          pages.push(
            rewritten && rewritten !== page
              ? await stageText(mediaOptions.destination, rewritten)
              : file
          );
        }
        return { ...result, pages };
      });
    await progress.confirm();
    const finishedCapture = stages.read((finished) => finished.capturePrefix);
    const stored = await storeImport({
      db: input.db,
      store: input.store,
      siteId: input.siteId,
      importRunId: input.importRunId,
      result: stages.take(),
      appOrigin: input.appOrigin
    });
    await deleteCapture(input.store, finishedCapture);
    await notify(input.db, input.siteId);
    return { snapshotId: stored.snapshotId };
  } catch (error) {
    if (error instanceof RunSupersededError) {
      log.warn(
        { importRunId: input.importRunId, siteId: input.siteId },
        "import stopped: the run was replaced"
      );
      return {};
    }
    await progress.flush();
    await scrubSecrets(input.db, input.importRunId).catch(() => undefined);
    const message = error instanceof Error ? error.message : "Import failed";
    const failed = await input.db
      .update(importRun)
      .set({ status: "failed", error: message, updatedAt: new Date() })
      .where(
        and(eq(importRun.id, input.importRunId), inArray(importRun.status, ["queued", "running"]))
      )
      .returning({ id: importRun.id });
    if (failed.length > 0) {
      await input.db.update(site).set({ status: "failed" }).where(eq(site.id, input.siteId));
    }
    await notify(input.db, input.siteId);
    emitFailure(
      failureLogger("import"),
      "import",
      { err: error, siteId: input.siteId, importRunId: input.importRunId },
      "import failed"
    );
    return {};
  } finally {
    try {
      await progress.stop();
      await clearing;
    } finally {
      await media?.close();
      await deleteCapture(input.store, staging);
      await renderer?.close().catch(() => undefined);
    }
  }
}
