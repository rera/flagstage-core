import { Records } from "./records";
import { verifiedChunks, collect, streamOf, writeStream } from "@flagstage/storage";
import {
  hydrateCaptured,
  stageText,
  describeTransfer,
  ANALYSIS_BYTES,
  captureFileKey,
  normalizeCapturePrefix
} from "../capture";
import { crawlSite, storagePath } from "../crawl";
import type { Importer, ImportOptions } from "../interface";
import { originOf } from "../site-url";
import type {
  CapturedFile,
  FidelityItem,
  ImportResult,
  MappedForm,
  PageFetch,
  RedirectRule,
  SkippedPage
} from "../types";
import { AreaCollector, areaRecord, entrySource, type DetectedArea } from "./areas";
import { AssetPlan } from "./assets";
import { CdaClient, type ApiFetch } from "./client";
import {
  apiBase,
  ContentfulConfigError,
  limitFor,
  parseContentfulConfig,
  redact,
  type ContentfulConfig
} from "./config";
import { buildData, candidatesOf, fieldTypesOf, type FieldTypes } from "./data";
import { deriveTemplate, type BlockRows, type Derived } from "./derive";
import {
  deriveEmbedTemplates,
  embedRenderer,
  embedTemplatePath,
  EMBED_KEY,
  type PageSample
} from "./embed-templates";
import { refineTemplate } from "./refine";
import { renderEmbeddedEntry } from "./embeds";
import { isFrameworkBundlePath, stripClientRuntime } from "./runtime";
import type { RenderEnv, RenderNote } from "./env";
import type { ContentGraph } from "./graph";
import { kebab, analyzeModel, type ModelAnalysis } from "./model";
import { PageIndex } from "./pages";
import { loadContent, canSync, type LoadResult } from "./source";
import {
  decodeState,
  encodeState,
  encodeStore,
  STATE_PATH,
  STORE_PATH,
  type SavedState,
  type SavedTemplate
} from "./state";
import { fallbackTemplate, renderTemplate, unboundPaths } from "./template";
import type { Asset, Locale } from "./types";

export const CONTENTFUL_IMPORTER_ID = "contentful";
export const TOKEN_SECRET = "accessToken";

const TEXT = new TextDecoder();
const ENCODER = new TextEncoder();

export function templatePath(typeId: string): string {
  return `_templates/cf-${typeId}.html`;
}

export function fragmentPath(typeId: string, entryId: string): string {
  return `_inc/contentful/${kebab(typeId)}-${entryId}.html`;
}

export function collectionPath(typeId: string): string {
  return `.flagstage/contentful/collections/${typeId}.json`;
}

export const REPORT_PATH = ".flagstage/contentful/report.json";

export type Connected = {
  client: CdaClient;
  config: ContentfulConfig;
  locales: Locale[];
  model: ModelAnalysis;
  fieldTypes: FieldTypes;
};

/**
 * Checks the space, environment, and token, then reads the content model.
 * Both the import and the dry run start here.
 */
export async function connect(
  config: ContentfulConfig,
  token: string,
  deps: ContentfulDeps = {}
): Promise<Connected> {
  if (!token.trim()) {
    throw new ContentfulConfigError(
      "The Contentful import needs a Content Delivery API access token."
    );
  }
  const client = new CdaClient({
    base: apiBase(config),
    spaceId: config.spaceId,
    environment: config.environment,
    accessToken: token,
    fetch: deps.fetch,
    sleep: deps.sleep
  });
  const locales = await client.locales();
  if (config.locale && !locales.some((locale) => locale.code === config.locale)) {
    throw new ContentfulConfigError(
      `The locale ${config.locale} is not in this space. It has ${locales.map((locale) => locale.code).join(", ")}.`
    );
  }
  const contentTypes = await client.contentTypes();
  const model = analyzeModel(contentTypes, config);
  const fieldTypes = fieldTypesOf(
    contentTypes.map((type) => ({ id: type.sys.id, fields: type.fields }))
  );
  return { client, config, locales, model, fieldTypes };
}

function pickSpread(ids: readonly string[], count: number): string[] {
  if (count <= 0 || ids.length === 0) return [];
  if (ids.length <= count) return [...ids];
  const out = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    const at = count === 1 ? 0 : Math.round((index * (ids.length - 1)) / (count - 1));
    const id = ids[at];
    if (id) out.add(id);
  }
  return [...out];
}

function loginGated(html: string): boolean {
  return (
    /<input[^>]+type=["']?password/i.test(html) ||
    /<title>[^<]*(sign in|log in|login)[^<]*<\/title>/i.test(html)
  );
}

function envFor(parts: Omit<RenderEnv, "page" | "stack">, page: RenderEnv["page"]): RenderEnv {
  return { ...parts, page, stack: [] };
}

type TemplateSource = {
  html: string;
  saved: SavedTemplate;
  derived?: Pick<Derived, "confidence" | "samples">;
  notes: string[];
};

export type ContentfulDeps = {
  /** Replaces `fetch` for API calls. Tests pass a mock. */
  fetch?: ApiFetch;
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds between requests to the public site while sampling. Default is the crawler's. */
  hostIntervalMs?: number;
};

/**
 * The importer is not detected from an address: nothing on a public site says
 * which Contentful space feeds it. It is chosen by name (`source: "contentful"`).
 */
export function createContentfulImporter(deps: ContentfulDeps = {}): Importer {
  return {
    id: CONTENTFUL_IMPORTER_ID,
    label: "Contentful",
    detect() {
      return null;
    },
    async run(options: ImportOptions): Promise<ImportResult> {
      const token = options.secrets?.[TOKEN_SECRET] ?? "";
      const prefix = normalizeCapturePrefix(
        options.capturePrefix ?? `imports/${options.siteId}/contentful/`
      );
      const records = new Records(options.store, prefix);
      try {
        return await runContentful(options, token, deps, records);
      } catch (error) {
        if (error instanceof Error) {
          error.message = redact(error.message, [token]);
        }
        throw error;
      } finally {
        await records.dispose();
      }
    }
  };
}

export const contentfulImporter: Importer = createContentfulImporter();

async function runContentful(
  options: ImportOptions,
  token: string,
  deps: ContentfulDeps,
  records: Records
): Promise<ImportResult> {
  if (!options.fetchPage) throw new Error("The importer needs a page fetch.");
  const fetchPage = options.fetchPage;
  const config = parseContentfulConfig(options.config);
  const origin = (config.publicOrigin ?? originOf(options.sourceUrl).origin).replace(/\/+$/, "");
  const connected = await connect(config, token, deps);
  const { client, locales, model, fieldTypes } = connected;
  if (model.included.length === 0) {
    throw new ContentfulConfigError(
      "No content types were selected, and none of the space's types look like pages."
    );
  }

  await options.onProgress?.({ stage: "discovering", pagesFound: 0, pagesDone: 0, skipped: [] });
  const previousState = decodeState(
    (await options.previous?.(STATE_PATH)) ?? null,
    config.spaceId,
    config.environment
  );
  let previousStore: AsyncIterable<Uint8Array> | null = null;
  if (previousState && canSync(config) && options.previous) {
    const ref = await options.previous.ref?.(STORE_PATH);
    if (ref?.hash && options.store)
      previousStore = verifiedChunks(options.store, { ...ref, hash: ref.hash });
    else {
      const bytes = await options.previous(STORE_PATH);
      if (bytes) previousStore = streamOf(bytes, "application/gzip").body;
    }
  }

  const load = await loadContent({
    records,
    client,
    config,
    model,
    locales,
    fieldTypes,
    previous: previousStore ? previousState : null,
    previousStore,
    onStep: async (found) => {
      await options.onProgress?.({
        stage: "discovering",
        pagesFound: found,
        pagesDone: 0,
        skipped: []
      });
    }
  });
  const { graph } = load;

  const pages = new PageIndex(graph, model, config, origin);
  await pages.assign(load.selected);
  const total = pagesTotal(load, model);
  await options.onProgress?.({ stage: "crawling", pagesFound: total, pagesDone: 0, skipped: [] });

  const assets = new AssetPlan(graph, config.assets);
  const areas = new AreaCollector();
  const notes: RenderNote[] = [];
  const embeddedForms = new Map<string, MappedForm>();
  const parts: Omit<RenderEnv, "page" | "stack"> = {
    graph,
    model,
    pages,
    assets,
    areas,
    notes,
    forms: {
      action: (formKey) => `${options.appOrigin}/f/${options.siteId}/${formKey}`,
      add: (form) => {
        if (!embeddedForms.has(form.formKey)) embeddedForms.set(form.formKey, form);
      }
    }
  };
  const skipped: SkippedPage[] = pages.skipped.map((entry) => ({
    path: entry.id,
    reason: entry.reason
  }));

  const templates = await resolveTemplates({
    options,
    fetchPage,
    config,
    connected,
    graph,
    load,
    pages,
    parts,
    origin,
    previousState,
    fieldTypes,
    deps
  });

  parts.embedTemplate = embedRenderer(
    new Map([...templates.embeds].map(([typeId, source]) => [typeId, source.html])),
    fieldTypes
  );

  const capturePrefix = options.store
    ? normalizeCapturePrefix(options.capturePrefix ?? `imports/${options.siteId}/contentful/`)
    : undefined;
  let remaining = ANALYSIS_BYTES;
  const files: CapturedFile[] = [];
  async function save(file: CapturedFile) {
    const size =
      file.body.length + (file.source ? Buffer.byteLength(JSON.stringify(file.source)) : 0);
    if (options.store && capturePrefix && size > remaining) {
      const { source: _source, ...deferred } = file;
      files.push(await stageText({ store: options.store, prefix: capturePrefix }, deferred));
    } else {
      remaining -= size;
      files.push(file);
    }
  }
  // Discovery passes must not register downloads, forms, areas or warnings.
  function preview(page: RenderEnv["page"]) {
    return envFor(
      {
        ...parts,
        assets: new AssetPlan(graph, config.assets),
        areas: new AreaCollector(),
        notes: [],
        forms: parts.forms && { action: parts.forms.action, add: () => {} }
      },
      page
    );
  }
  const pagePaths: Record<string, string> = {};
  const unbound = new Map<string, { type: string; path: string; pages: number }>();
  let done = 0;
  for (const [typeId, ids] of load.selected) {
    const analysis = model.types.get(typeId);
    if (!analysis) continue;
    if (analysis.role === "page") {
      const template = templates.sources.get(typeId);
      if (!template) continue;
      for (const id of ids) {
        const path = pages.pathOf(id);
        if (!path) continue;
        const page = { id, path, type: typeId };
        const entry = await graph.prepare(id, (target) =>
          renderTemplate(template.html, buildData(target, preview(page), fieldTypes), graph)
        );
        if (!entry) continue;
        const env = envFor(parts, page);
        const data = buildData(entry, env, fieldTypes);
        const html = renderTemplate(template.html, data);
        for (const missing of unboundPaths(template.html, data)) {
          const key = `${typeId}|${missing}`;
          const seen = unbound.get(key) ?? { type: typeId, path: missing, pages: 0 };
          seen.pages += 1;
          unbound.set(key, seen);
        }
        const output = storagePath(path);
        await save({
          path: output,
          body: ENCODER.encode(html),
          contentType: "text/html; charset=utf-8",
          source: entrySource(entry)
        });
        pagePaths[id] = path;
        done += 1;
        if (done % 25 === 0) {
          await options.onProgress?.({
            stage: "crawling",
            pagesFound: total,
            pagesDone: done,
            pagesProcessed: done,
            skipped
          });
        }
      }
    } else if (analysis.role === "element") {
      for (const id of ids) {
        const path = fragmentPath(typeId, id);
        const page = { id, path: "/" + path, type: typeId };
        const entry = await graph.prepare(id, (target) =>
          renderEmbeddedEntry(target, preview(page), "block")
        );
        if (!entry) continue;
        const env = envFor(parts, page);
        await save({
          path,
          body: ENCODER.encode(`${renderEmbeddedEntry(entry, env, "block")}\n`),
          contentType: "text/html; charset=utf-8"
        });
      }
    }
  }
  for (const item of unbound.values()) {
    notes.push({
      page: `(${item.pages} ${item.type} ${item.pages === 1 ? "page" : "pages"})`,
      kind: "unbound-placeholder",
      detail: `The ${item.type} template reads ${item.path}, which ${item.pages === 1 ? "this entry has" : "these entries have"} no value for. It prints nothing there.`
    });
  }
  for (const [typeId, template] of templates.sources) {
    await save({
      path: templatePath(typeId),
      body: ENCODER.encode(template.html),
      contentType: "text/html; charset=utf-8"
    });
  }
  for (const [typeId, template] of templates.embeds) {
    await save({
      path: embedTemplatePath(typeId),
      body: ENCODER.encode(template.html),
      contentType: "text/html; charset=utf-8"
    });
  }

  await options.onProgress?.({
    stage: "rewriting",
    pagesFound: total,
    pagesDone: done,
    pagesProcessed: done,
    skipped
  });

  const assetBudget = Math.max(0, options.caps.maxAssets - templates.crawl.assets.length);
  const rehosted = await assets.download(fetchPage, {
    maxAssets: assetBudget,
    stream: options.store
      ? async (path, type, body) => {
          if (options.store)
            await writeStream(options.store, captureFileKey(capturePrefix ?? "", path), body, type);
        }
      : undefined,
    save: options.store
      ? async (file) => {
          const prefix = capturePrefix ?? "";
          await options.store?.put(captureFileKey(prefix, file.path), file.body, file.contentType);
          return { path: file.path, body: new Uint8Array(), contentType: file.contentType };
        }
      : undefined
  });

  const detected = areas.list();
  for (const [typeId, template] of [...templates.sources, ...templates.embeds]) {
    for (const area of template.saved.areas ?? []) {
      detected.push({
        id: `template:${typeId}:${area.kind}:${area.where}`,
        kind: area.kind,
        origin: "template",
        contentType: typeId,
        evidence: area.evidence,
        config: { where: area.where }
      });
    }
  }
  detected.sort((left, right) => (left.id < right.id ? -1 : 1));

  const collections = await collectionFiles(
    load,
    model,
    pages,
    graph,
    options.store,
    capturePrefix
  );
  const state = nextState({
    config,
    load,
    pages: pagePaths,
    templates: templates.saved,
    siteFiles: templates.crawl.assets.map((file) => ({
      path: file.path,
      contentType: file.contentType
    }))
  });
  const metaFiles: CapturedFile[] = [
    {
      path: STATE_PATH,
      body: encodeState(state),
      contentType: "application/json"
    },
    ...collections,
    ...areaRecord(detected),
    {
      path: REPORT_PATH,
      body: ENCODER.encode(
        JSON.stringify(
          reportJson({
            config,
            load,
            model,
            pages,
            templates: templates.saved,
            areas: detected,
            notes
          }),
          null,
          2
        )
      ),
      contentType: "application/json"
    }
  ];
  if (load.synced.entries.size > 0 || load.synced.assets.size > 0) {
    const body = syncStore(graph, load, records);
    const contentType = "application/gzip";
    if (options.store && capturePrefix) {
      const stored = await describeTransfer(captureFileKey(capturePrefix, STORE_PATH), body, {
        store: options.store,
        contentType
      });
      metaFiles.push({ path: STORE_PATH, body: new Uint8Array(), stored, contentType });
    } else metaFiles.push({ path: STORE_PATH, body: await collect(body), contentType });
  }

  const livePaths = new Set(Object.values(pagePaths));
  const redirects: RedirectRule[] = [];
  for (const [id, path] of Object.entries(pagePaths)) {
    const before = previousState?.pages[id];
    if (before && before !== path && !livePaths.has(before)) {
      redirects.push({ fromPath: before, toPath: path, source: CONTENTFUL_IMPORTER_ID });
    }
  }

  const pageFiles = files.filter((file) => !file.path.startsWith("assets/"));
  const assetFiles = [...templates.crawl.assets, ...rehosted.files];
  const result: ImportResult = {
    ...(capturePrefix ? { capturePrefix } : {}),
    pages: [...pageFiles, ...metaFiles],
    assets: assetFiles,
    assetRewrites: assets.rewrites(),
    ...(assets.linkedHosts().length > 0 ? { linkedHosts: assets.linkedHosts() } : {}),
    redirects,
    pagePaths: [...livePaths].sort(),
    forms: [...keptForms(templates), ...embeddedForms.values()],
    report: {
      forms: templates.crawl.report.forms,
      plugins: [
        ...templates.crawl.report.plugins,
        ...noteItems(notes),
        ...assetNoteItems(assets.notes),
        ...unresolvedItems(load),
        ...templateItems(templates.sources)
      ],
      missingAssets: [...templates.crawl.report.missingAssets, ...rehosted.missing],
      cssBackgrounds: templates.crawl.report.cssBackgrounds,
      uncertain: []
    },
    stats: {
      pages: done,
      assets: assetFiles.length,
      stage: "rewriting",
      pagesFound: total,
      pagesDone: done,
      pagesProcessed: done,
      skipped
    }
  };
  return result;
}

function pagesTotal(load: LoadResult, model: ModelAnalysis): number {
  let total = 0;
  for (const [type, ids] of load.selected) {
    if (model.types.get(type)?.role === "page") total += ids.length;
  }
  return total;
}

type ResolvedTemplates = {
  sources: Map<string, TemplateSource>;
  /** Templates for the entries inside page sections, by content type. */
  embeds: Map<string, TemplateSource>;
  saved: Record<string, SavedTemplate>;
  crawl: ImportResult;
};

const EMPTY_CRAWL: ImportResult = {
  pages: [],
  assets: [],
  redirects: [],
  forms: [],
  report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
  stats: { pages: 0, assets: 0 }
};

async function resolveTemplates(input: {
  options: ImportOptions;
  fetchPage: PageFetch;
  config: ContentfulConfig;
  connected: Connected;
  graph: ContentGraph;
  load: LoadResult;
  pages: PageIndex;
  parts: Omit<RenderEnv, "page" | "stack">;
  origin: string;
  previousState: SavedState | null;
  fieldTypes: FieldTypes;
  deps: ContentfulDeps;
}): Promise<ResolvedTemplates> {
  const { options, config, connected, load, pages, parts, origin, fieldTypes } = input;
  const { model } = connected;
  const sources = new Map<string, TemplateSource>();
  const embeds = new Map<string, TemplateSource>();
  const saved: Record<string, SavedTemplate> = {};
  const wanted: Array<{ typeId: string; ids: string[] }> = [];
  const blocks: BlockRows[] = [];
  // Sampling renders every section of a sampled page to find its values. What it reads or finds must
  // not reach the import: a file only the sample used would be downloaded, the sampled page would
  // become the home of an area that every page of the type shows, and a form the template does not
  // show would be listed.
  const sampling = {
    ...parts,
    assets: new AssetPlan(input.graph, config.assets),
    areas: new AreaCollector(),
    notes: [],
    ...(parts.forms ? { forms: { action: parts.forms.action, add: () => {} } } : {})
  };

  for (const [key, previous] of Object.entries(input.previousState?.templates ?? {})) {
    if (!key.startsWith(EMBED_KEY) || config.refreshTemplates) continue;
    const typeId = key.slice(EMBED_KEY.length);
    const kept = await options.previous?.(embedTemplatePath(typeId));
    if (!kept) continue;
    embeds.set(typeId, {
      html: TEXT.decode(kept),
      saved: previous,
      notes: ["Reused the template from the previous import."]
    });
    saved[key] = previous;
  }

  for (const [typeId, ids] of load.selected) {
    const analysis = model.types.get(typeId);
    if (analysis?.role !== "page" || ids.length === 0) continue;
    const kept = config.refreshTemplates ? null : await options.previous?.(templatePath(typeId));
    const previous = input.previousState?.templates[typeId];
    if (kept && previous) {
      sources.set(typeId, {
        html: TEXT.decode(kept),
        saved: previous,
        notes: ["Reused the template from the previous import."]
      });
      saved[typeId] = previous;
      continue;
    }
    wanted.push({
      typeId,
      ids: pickSpread(
        ids.filter((id) => pages.pathOf(id)),
        config.templateSamples
      )
    });
  }

  const urls = wanted.flatMap((item) =>
    item.ids.flatMap((id) => {
      const path = pages.pathOf(id);
      return path ? [`${origin}${path}`] : [];
    })
  );
  let crawl = EMPTY_CRAWL;
  const crawlNotes: string[] = [];
  if (urls.length > 0) {
    try {
      crawl = await crawlSite({
        ...options,
        sourceUrl: origin,
        urls,
        seeds: [],
        hostIntervalMs: input.deps.hostIntervalMs ?? options.hostIntervalMs,
        capturePrefix: options.store
          ? normalizeCapturePrefix(
              options.capturePrefix ?? `imports/${options.siteId}/contentful/`
            ) + "templates/"
          : undefined,
        onProgress: undefined,
        media: undefined,
        caps: { ...options.caps, maxPages: urls.length }
      });
      if (options.store) crawl = await hydrateCaptured(options.store, crawl);
    } catch (error) {
      crawlNotes.push(
        error instanceof Error ? error.message : "The public site could not be read."
      );
    }
  }
  if (input.previousState) {
    const carried: CapturedFile[] = [];
    for (const item of input.previousState.siteFiles) {
      if (crawl.assets.some((asset) => asset.path === item.path)) continue;

      const ref = await options.previous?.ref?.(item.path);
      if (ref?.hash && options.store) {
        carried.push({
          ...item,
          body: new Uint8Array(),
          stored: { key: ref.key, size: ref.size, hash: ref.hash }
        });
        continue;
      }
      const body = await options.previous?.(item.path);
      if (body) carried.push({ path: item.path, body, contentType: item.contentType });
    }
    crawl = { ...crawl, assets: [...carried, ...crawl.assets] };
  }
  crawl = { ...crawl, assets: crawl.assets.filter((file) => !isFrameworkBundlePath(file.path)) };
  let runtimeRemoved = 0;
  const crawled = new Map(
    crawl.pages
      .filter((file) => !file.stored)
      .map((file) => {
        const stripped = stripClientRuntime(TEXT.decode(file.body));
        runtimeRemoved += stripped.removed;
        return [file.path, stripped.html];
      })
  );

  for (const item of wanted) {
    const analysis = model.types.get(item.typeId);
    if (!analysis) continue;
    const samples: PageSample[] = [];
    const notes: string[] = [...crawlNotes];
    for (const id of item.ids) {
      const path = pages.pathOf(id);
      if (!path) continue;
      const html = crawled.get(storagePath(path));
      if (html === undefined) {
        notes.push(`${path} did not load from the public site.`);
        continue;
      }
      if (loginGated(html)) {
        notes.push(`${path} is behind a login, so it was not sampled.`);
        continue;
      }
      const env = envFor(sampling, { id, path, type: item.typeId });
      const entry = await input.graph.prepare(
        id,
        (target) => candidatesOf(buildData(target, env, fieldTypes)),
        "sample"
      );
      if (!entry) {
        notes.push(path + " could not be sampled within the linked content budget.");
        continue;
      }
      const data = buildData(entry, env, fieldTypes);
      samples.push({
        url: `${origin}${path}`,
        html,
        data,
        candidates: candidatesOf(data),
        path,
        id
      });
    }
    let derived: Derived | null = null;
    if (samples.length > 0) {
      derived = deriveTemplate(samples, {
        bodyPath: analysis.fields.body ? "body" : undefined,
        origin,
        looksLikePage: (path) => pages.looksLikePage(path),
        selfPaths: (index) => samples[index]?.path ?? ""
      });
      if (derived) {
        derived = { ...derived, html: refineTemplate(derived.html, derived.base, origin) };
        blocks.push(...derived.blocks);
      } else {
        notes.push("No entry value was found on the sampled pages.");
      }
    } else if (config.templateSamples > 0) {
      notes.push("No public page could be sampled for this type.");
    }
    if (derived) {
      notes.push(...derived.notes);
      const template: SavedTemplate = {
        urls: samples.map((sample) => sample.url),
        origin: "derived",
        bindings: derived.bindings.length,
        ...(derived.areas.length > 0 ? { areas: derived.areas } : {})
      };
      sources.set(item.typeId, {
        html: derived.html,
        saved: template,
        derived: { confidence: derived.confidence, samples: derived.samples },
        notes
      });
      saved[item.typeId] = template;
    } else {
      const template: SavedTemplate = { urls: [], origin: "fallback", bindings: 0 };
      sources.set(item.typeId, {
        html: fallbackTemplate(analysis, input.graph.chain[0] ?? "en"),
        saved: template,
        notes: [...notes, "A plain template was generated from the content model instead."]
      });
      saved[item.typeId] = template;
    }
  }
  for (const item of await deriveEmbedTemplates({
    blocks,
    skip: new Set(embeds.keys()),
    graph: input.graph,
    model,
    fieldTypes,
    origin,
    envFor: (entry) =>
      envFor(sampling, {
        id: entry.id,
        path: `/${fragmentPath(entry.type, entry.id)}`,
        type: entry.type
      }),
    looksLikePage: (path) => pages.looksLikePage(path)
  })) {
    const template: SavedTemplate = {
      urls: item.urls,
      origin: "derived",
      bindings: item.derived.bindings.length,
      ...(item.derived.areas.length > 0 ? { areas: item.derived.areas } : {})
    };
    embeds.set(item.typeId, {
      html: item.html,
      saved: template,
      derived: { confidence: item.derived.confidence, samples: item.derived.samples },
      notes: item.derived.notes
    });
    saved[`${EMBED_KEY}${item.typeId}`] = template;
  }
  if (runtimeRemoved > 0) {
    crawl = {
      ...crawl,
      report: {
        ...crawl.report,
        plugins: [
          ...crawl.report.plugins,
          {
            page: "(every sampled page)",
            kind: "client-runtime",
            detail: `${runtimeRemoved} script${runtimeRemoved === 1 ? "" : "s"} that carry one page's data for the site's client runtime (Next.js or Nuxt) were removed, so imported pages are static.`
          }
        ]
      }
    };
  }
  return { sources, embeds, saved, crawl };
}

/** Forms found on sampled pages that a template still carries. A form that was replaced by an entry's own markup is not on the site. */
function keptForms(templates: ResolvedTemplates): ImportResult["forms"] {
  const html = [...templates.sources.values(), ...templates.embeds.values()]
    .map((source) => source.html)
    .join("\n");
  return templates.crawl.forms.filter((form) => html.includes(form.formKey));
}

async function collectionFiles(
  load: LoadResult,
  model: ModelAnalysis,
  pages: PageIndex,
  graph: ContentGraph,
  store: ImportOptions["store"],
  prefix?: string
): Promise<CapturedFile[]> {
  const files: CapturedFile[] = [];
  for (const [typeId, ids] of load.selected) {
    const analysis = model.types.get(typeId);
    if (!analysis) continue;
    const { role, fields } = analysis;
    async function* collection() {
      yield Buffer.from(
        JSON.stringify({ version: 1, contentType: typeId, role }, null, 1).slice(0, -2) +
          ',\n "items": ['
      );
      let comma = "";
      for (const id of [...ids].sort()) {
        const entry = await graph.prepare(id);
        if (!entry) continue;
        const title = fields.title ? entry.fields[fields.title] : undefined;
        const date = fields.date ? entry.fields[fields.date] : undefined;
        const item = {
          id,
          path: pages.pathOf(id) ?? null,
          title: typeof title === "string" ? title : null,
          date: typeof date === "string" ? date : (entry.createdAt ?? null),
          updatedAt: entry.updatedAt ?? null
        };
        yield Buffer.from(comma + "\n  " + JSON.stringify(item, null, 1).replaceAll("\n", "\n  "));
        comma = ",";
      }
      yield Buffer.from(comma ? "\n ]\n}" : "]\n}");
    }
    const path = collectionPath(typeId);
    const contentType = "application/json";
    if (store && prefix) {
      const stored = await describeTransfer(captureFileKey(prefix, path), collection(), {
        store,
        contentType
      });
      files.push({ path, contentType, stored, body: new Uint8Array() });
    } else files.push({ path, contentType, body: await collect(collection()) });
  }
  return files;
}

function nextState(input: {
  config: ContentfulConfig;
  load: LoadResult;
  pages: Record<string, string>;
  templates: Record<string, SavedTemplate>;
  siteFiles: SavedState["siteFiles"];
}): SavedState {
  return {
    version: 1,
    spaceId: input.config.spaceId,
    environment: input.config.environment,
    savedAt: new Date().toISOString(),
    syncTokens: input.load.syncTokens,
    pages: input.pages,
    templates: input.templates,
    siteFiles: input.siteFiles
  };
}

function syncStore(graph: ContentGraph, load: LoadResult, records: Records) {
  const referenced = new Set<string>();
  async function* entries() {
    function* orderedIds() {
      yield* load.synced.entries;
      for (const id of records.entries.keys()) if (!load.synced.entries.has(id)) yield id;
    }
    for (const id of orderedIds()) {
      const resolved = await graph.prepare(id);
      if (!resolved) continue;
      for (const link of graph.linksOfResolved(resolved)) {
        if (link.sys.linkType === "Asset") referenced.add(link.sys.id);
      }
      if (load.synced.entries.has(id)) yield graph.entries.get(id)!;
    }
  }
  async function* assets() {
    for (const id of load.synced.assets) {
      const ref = records.assets.get(id);
      if (ref && referenced.has(id)) yield await records.read<Asset>(ref);
    }
  }
  return encodeStore(entries(), assets());
}

function reportJson(input: {
  config: ContentfulConfig;
  load: LoadResult;
  model: ModelAnalysis;
  pages: PageIndex;
  templates: Record<string, SavedTemplate>;
  areas: DetectedArea[];
  notes: RenderNote[];
}) {
  const { config, load, model } = input;
  return {
    version: 1,
    importedAt: new Date().toISOString(),
    space: config.spaceId,
    environment: config.environment,
    locale: load.graph.chain[0] ?? null,
    types: [...load.perType.values()].map((entry) => ({
      ...entry,
      role: model.types.get(entry.id)?.role,
      urlPattern: model.types.get(entry.id)?.urlPattern ?? null,
      limit: limitFor(config, entry.id),
      template: input.templates[entry.id] ?? null
    })),
    skipped: input.pages.skipped,
    collisions: input.pages.collisions,
    unresolved: load.unresolved.map((item) => ({ from: item.from, link: item.link.sys })),
    areas: input.areas.length,
    notes: input.notes.length
  };
}

function noteItems(notes: RenderNote[]): FidelityItem[] {
  const seen = new Set<string>();
  const out: FidelityItem[] = [];
  for (const note of notes) {
    const key = `${note.page}|${note.kind}|${note.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ page: note.page, kind: note.kind, detail: note.detail });
    if (out.length >= 200) break;
  }
  return out;
}

function assetNoteItems(notes: AssetPlan["notes"]): FidelityItem[] {
  return notes.map((note) => ({
    page: `asset ${note.id}`,
    kind: "asset",
    detail: note.reason
  }));
}

function unresolvedItems(load: LoadResult): FidelityItem[] {
  return load.unresolved.slice(0, 200).map((item) => ({
    page: `entry ${item.from}`,
    kind: "unresolved-link",
    detail: `It links to a ${item.link.sys.linkType.toLowerCase()} (${item.link.sys.id}) that is not published.`
  }));
}

function templateItems(sources: Map<string, TemplateSource>): FidelityItem[] {
  const out: FidelityItem[] = [];
  for (const [typeId, source] of sources) {
    if (source.saved.origin === "fallback") {
      out.push({
        page: `(every ${typeId} page)`,
        kind: "template",
        detail: source.notes.join(" ") || "A plain template was generated from the content model."
      });
    } else if (source.derived && source.derived.confidence === "low") {
      out.push({
        page: `(every ${typeId} page)`,
        kind: "template",
        detail: `The template came from ${source.derived.samples} sampled page and is low confidence.`
      });
    }
  }
  return out;
}
