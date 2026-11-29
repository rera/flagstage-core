import { createHash } from "node:crypto";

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

const BUILD_HOOKS = ["index", "generate", "transform", "edge", "client"] as const;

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
  private readonly facts: PageFacts[] = [];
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
          options.configText,
          site,
          active.map((item) => [item.plugin.id, item.plugin.version, item.plugin.priority])
        ])
      )
      .digest("hex");
    this.clientEntries = entries;
    this.clientFiles = files;
    this.consent = this.consentDefaults();
  }

  /** Null when no enabled plugin has a build hook, so a plain site pays nothing. */
  static create(options: PluginBuildOptions): PluginBuild | null {
    const file = parsePluginsFile(options.configText);
    const active = resolvePlugins(file)
      .filter((item) => item.enabled)
      .filter((item) => BUILD_HOOKS.some((hook) => typeof item.plugin.hooks[hook] === "function"))
      .sort(
        (a, b) => b.plugin.priority - a.plugin.priority || a.plugin.id.localeCompare(b.plugin.id)
      );
    if (active.length === 0) return null;
    return new PluginBuild(active, options, options.site ?? {});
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
    this.facts.push(facts);
    return this.transform(path, html);
  }

  /**
   * Add pages indexed by an earlier build under the same fingerprint, without
   * reading them again. A page indexed here must not be passed to
   * {@link PluginBuild.page}.
   */
  seed(pages: readonly PageFacts[]): void {
    this.facts.push(...pages);
  }

  /** The index records of every page so far, in path order. */
  indexed(): PageFacts[] {
    return [...this.facts].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /** Run `transform` on a page that is not indexed, such as a generated listing. */
  transform(path: string, html: string): string {
    let out = html;
    for (const item of this.active) {
      const hook = item.plugin.hooks.transform;
      if (!hook) continue;
      out = this.guard(item, () =>
        hook(
          out,
          { path, url: publicUrl(path) },
          { ...this.context(item), readFile: this.options.readFile }
        )
      );
    }
    return this.clientEntries.length > 0 ? injectLoader(out) : out;
  }

  /** Run `generate`, `edge`, and write the client loader. */
  finish(finish: FinishOptions = {}): GeneratedFile[] {
    const pages = this.indexed();
    const index: SiteIndex = { pages };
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
    return { ...file, body: this.transform(file.path, html) };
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
      if (error instanceof PluginBuildError || error instanceof PluginConfigError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new PluginBuildError(`Plugin "${item.plugin.id}" failed. ${detail}`, item.plugin.id);
    }
  }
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
