import { createHash } from "node:crypto";

import {
  COLLECTIONS_PATH,
  CollectionsError,
  hasCollections,
  parseCollectionsFile,
  renderCollections,
  type CollectionsFile
} from "./collections";
import { EDGE_FILE, serializeEdgeRules } from "./edge";
import { extractPageFacts, isHtmlPath, publicUrl } from "./facts";
import {
  buildClientModules,
  injectLoader,
  loaderFile,
  type IslandEntry,
  type IslandsManifest
} from "./islands";
import { PluginConfigError, parsePluginsFile, resolvePlugins, type ResolvedPlugin } from "./config";
import type {
  ChangedSet,
  CollectionSource,
  ConsentCategory,
  EdgeRule,
  GeneratedFile,
  HookContext,
  PageFacts,
  SiteIndex,
  SiteInfo
} from "./types";

export class PluginBuildError extends Error {
  readonly pluginId: string | undefined;

  constructor(message: string, pluginId?: string) {
    super(message);
    this.name = "PluginBuildError";
    this.pluginId = pluginId;
  }
}

const PRIVATE = new Set(["_inc", "_templates", ".flagstage"]);

const BUILD_HOOKS = ["index", "generate", "transform", "edge", "client", "collections"] as const;
const CONTENT_INDEX_VERSION = 2;

export type PluginBuildOptions = {
  /** Text of `.flagstage/plugins.json`, or null when the site has none. */
  configText: string | null;
  site?: SiteInfo;
  /** Read one source file as text. */
  readFile(path: string): string | null;
};

export type FinishOptions = {
  changed?: ChangedSet;
  /** Resolve include directives in a generated page before plugins transform it. */
  prepare?(path: string, html: string): string;
};

/**
 * One build's plugin run. Feed it every public page with {@link PluginBuild.page},
 * then call {@link PluginBuild.finish}. Pages are not kept: each one is indexed
 * and transformed as it passes, so memory does not grow with the site.
 */
export class PluginBuild {
  /**
   * Names the config and the plugins this build ran. Pages indexed and
   * transformed under one fingerprint are still right under the same one.
   */
  readonly fingerprint: string;
  private readonly facts = new Map<string, PageFacts>();
  /** Pages with collection blocks, held until the index is whole. */
  private readonly deferred = new Map<string, string>();
  private readonly collections: CollectionsFile | null;
  private readonly clientEntries: IslandEntry[];
  private readonly clientFiles: GeneratedFile[];
  private readonly consent: IslandsManifest["defaults"];

  private constructor(
    private readonly active: ResolvedPlugin[],
    private readonly options: PluginBuildOptions,
    private readonly site: SiteInfo
  ) {
    const entries: IslandEntry[] = [];
    const files: GeneratedFile[] = [];
    for (const item of active) {
      const modules = this.guard(item, () => item.plugin.hooks.client?.(this.context(item)) ?? []);
      for (const built of this.guard(item, () => buildClientModules(item.plugin.id, modules))) {
        entries.push(built.entry);
        files.push(built.file);
      }
    }
    this.fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          CONTENT_INDEX_VERSION,
          options.configText,
          site,
          active.map((item) => [item.plugin.id, item.plugin.version, item.plugin.priority])
        ])
      )
      .digest("hex");
    this.clientEntries = entries;
    this.clientFiles = files;
    this.consent = this.consentDefaults();
    this.collections = parseCollections(options.readFile);
  }

  /**
   * Null when no enabled plugin has a build hook and the site has no
   * `.flagstage/collections.json`, so a plain site pays nothing.
   */
  static create(options: PluginBuildOptions): PluginBuild | null {
    const file = parsePluginsFile(options.configText);
    const active = resolvePlugins(file)
      .filter((item) => item.enabled)
      .filter((item) => BUILD_HOOKS.some((hook) => typeof item.plugin.hooks[hook] === "function"))
      .sort(
        (a, b) => b.plugin.priority - a.plugin.priority || a.plugin.id.localeCompare(b.plugin.id)
      );
    if (active.length === 0 && options.readFile(COLLECTIONS_PATH) === null) return null;
    return new PluginBuild(active, options, options.site ?? {});
  }

  /** The index records of every page so far, in path order. */
  indexed(): PageFacts[] {
    return [...this.facts.values()].sort(byPath);
  }

  /**
   * Add pages indexed by an earlier build under the same fingerprint, without
   * reading them again. A page fed later with {@link PluginBuild.page} takes
   * the place of its record.
   */
  seed(pages: readonly PageFacts[]): void {
    for (const page of pages) this.facts.set(page.path, page);
  }

  /** Source paths of the pages that carry collection blocks. */
  collectionPages(): string[] {
    return [...this.deferred.keys()].sort();
  }

  /** Index one public page and return its HTML as the output should have it. */
  page(path: string, html: string): string {
    if (!isHtmlPath(path)) return html;
    const facts = extractPageFacts(path, html);
    for (const item of this.active) {
      const hook = item.plugin.hooks.index;
      if (!hook) continue;
      const added = this.guard(item, () => hook({ path, html, facts }, this.context(item)));
      if (added) facts.fields[item.plugin.id] = added;
    }
    this.facts.set(path, facts);
    const out = this.transform(path, html);
    if (hasCollections(out)) this.deferred.set(path, out);
    else this.deferred.delete(path);
    return out;
  }

  /** Run `transform` on a page that is not indexed, such as a generated listing. */
  transform(path: string, html: string): string {
    let out = html;
    for (const item of this.active) {
      const hook = item.plugin.hooks.transform;
      if (!hook) continue;
      out = this.guard(item, () => hook(out, { path, url: publicUrl(path) }, this.context(item)));
    }
    return this.clientEntries.length > 0 ? injectLoader(out) : out;
  }

  /**
   * Run `generate` and `edge`, write the client loader, and render the
   * collection blocks. A page that has blocks comes back here with them
   * filled and `replaces` set, since it could not be rendered before the
   * whole index was known.
   */
  finish(finish: FinishOptions = {}): GeneratedFile[] {
    const pages = this.indexed();
    const index: SiteIndex = { pages };
    this.sources = this.collectionSources();
    this.index = index;
    const changed: ChangedSet = finish.changed ?? {
      all: true,
      paths: new Set(pages.map((page) => page.path))
    };
    const out = new Map<string, GeneratedFile & { owner: string }>();
    const add = (owner: string, file: GeneratedFile) => {
      const path = safeOutputPath(owner, file.path);
      const previous = out.get(path);
      if (previous) {
        throw new PluginBuildError(
          `Plugin "${owner}" and plugin "${previous.owner}" both generate ${path}.`,
          owner
        );
      }
      out.set(path, { ...file, path, owner });
    };
    for (const [path, html] of [...this.deferred].sort(([a], [b]) => (a < b ? -1 : 1))) {
      add("flagstage", { path, body: this.collect(path, html), replaces: true });
    }
    const rules: EdgeRule[] = [];
    for (const item of this.active) {
      const generate = item.plugin.hooks.generate;
      if (generate) {
        const files = this.guard(item, () =>
          generate({ ...this.context(item), index, changed, readFile: this.options.readFile })
        );
        for (const file of files)
          add(item.plugin.id, this.finishFile(item.plugin.id, file, finish));
      }
      const edge = item.plugin.hooks.edge;
      if (edge)
        rules.push(
          ...this.guard(item, () =>
            edge({ ...this.context(item), index, readFile: this.options.readFile })
          )
        );
    }
    if (this.clientEntries.length > 0) {
      add("flagstage", loaderFile(this.clientEntries, this.consent));
      for (const file of this.clientFiles) add("flagstage", file);
    }
    if (rules.length > 0) {
      add("flagstage", {
        path: EDGE_FILE,
        body: serializeEdgeRules(rules),
        contentType: "application/json"
      });
    }
    return [...out.values()]
      .map(({ owner: _owner, ...file }) => file)
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  private finishFile(owner: string, file: GeneratedFile, finish: FinishOptions): GeneratedFile {
    if (!isHtmlPath(file.path) || typeof file.body !== "string") return file;
    const html = finish.prepare ? finish.prepare(file.path, file.body) : file.body;
    return { ...file, body: this.collect(file.path, this.transform(file.path, html)) };
  }

  private sources: Record<string, CollectionSource> = {};
  private index: SiteIndex = { pages: [] };

  private collect(path: string, html: string): string {
    if (!hasCollections(html)) return html;
    return renderCollections(html, path, {
      config: this.collections,
      index: this.index,
      sources: this.sources,
      readFile: this.options.readFile
    });
  }

  private collectionSources(): Record<string, CollectionSource> {
    const sources: Record<string, CollectionSource> = {};
    const owners = new Map<string, string>();
    for (const item of this.active) {
      const hook = item.plugin.hooks.collections;
      if (!hook) continue;
      const provided = this.guard(item, () =>
        hook({ ...this.context(item), readFile: this.options.readFile })
      );
      for (const [name, source] of Object.entries(provided)) {
        const owner = owners.get(name);
        if (owner) {
          throw new PluginBuildError(
            `Plugin "${item.plugin.id}" and plugin "${owner}" both provide the collection source "${name}".`,
            item.plugin.id
          );
        }
        owners.set(name, item.plugin.id);
        sources[name] = (request) => this.guard(item, () => source(request));
      }
    }
    return sources;
  }

  private consentDefaults(): IslandsManifest["defaults"] {
    const votes = new Map<ConsentCategory, boolean>();
    for (const item of this.active) {
      const hook = item.plugin.hooks.consentDefaults;
      if (!hook) continue;
      const said = this.guard(item, () => hook(this.context(item)));
      for (const [category, value] of Object.entries(said) as Array<[ConsentCategory, boolean]>) {
        votes.set(category, (votes.get(category) ?? true) && value === true);
      }
    }
    return Object.fromEntries(votes);
  }

  private context(item: ResolvedPlugin): HookContext<unknown> {
    return { settings: item.settings, site: this.site };
  }

  private guard<T>(item: ResolvedPlugin, run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (
        error instanceof PluginBuildError ||
        error instanceof PluginConfigError ||
        error instanceof CollectionsError
      ) {
        throw error;
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new PluginBuildError(`Plugin "${item.plugin.id}" failed. ${detail}`, item.plugin.id);
    }
  }
}

function byPath(a: PageFacts, b: PageFacts): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function parseCollections(readFile: (path: string) => string | null): CollectionsFile | null {
  return parseCollectionsFile(readFile(COLLECTIONS_PATH));
}

function safeOutputPath(owner: string, path: string): string {
  const parts = path.split("/");
  const bad =
    path === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    parts.some((part) => part === "" || part === "." || part === "..");
  if (bad)
    throw new PluginBuildError(`Plugin "${owner}" generated an unsafe path "${path}".`, owner);
  const privateDirectory = parts.find((part) => PRIVATE.has(part));
  if (privateDirectory) {
    throw new PluginBuildError(
      `Plugin "${owner}" cannot generate into ${privateDirectory}/ ("${path}").`,
      owner
    );
  }
  return path;
}
