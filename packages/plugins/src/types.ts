import type { z } from "zod";

/** Consent categories a client module or script can be gated on. */
export const CONSENT_CATEGORIES = ["necessary", "functional", "analytics", "marketing"] as const;
export type ConsentCategory = (typeof CONSENT_CATEGORIES)[number];

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * Structured data an importer has for a page besides its rendered HTML,
 * such as a WordPress post or a Contentful entry. `kind` names the shape,
 * for example `wordpress.post` or `contentful.entry`.
 */
export type SourceData = {
  kind: string;
  data: unknown;
};

/** The facts every plugin can read. One record per public page. */
export type PageFacts = {
  /** File path in the build output, such as `news/story.html`. */
  path: string;
  /** Public URL path, such as `/news/story.html`. */
  url: string;
  title: string;
  description: string;
  /** ISO 8601 or whatever the page declared. Empty when the page has no date. */
  date: string;
  section: string;
  tags: string[];
  image: string;
  /** Plugin-defined facts, keyed by plugin id. */
  fields: Record<string, unknown>;
};

export type SiteIndex = {
  pages: PageFacts[];
};

/** Which pages a build touched. A full build sets `all`. */
export type ChangedSet = {
  all: boolean;
  /** Output paths of the pages that changed. A full build lists every page. */
  paths: ReadonlySet<string>;
};

export type SiteInfo = {
  siteId?: string;
  /** Origin of the app, such as `https://app.example.com`. */
  appOrigin?: string;
};

export type HookContext<S> = {
  settings: S;
  site: SiteInfo;
};

/** What `transform` can use beyond the plugin's settings. */
export type TransformContext<S> = HookContext<S> & {
  /** Read a source file as text, or null when it does not exist. */
  readFile(path: string): string | null;
};

export type PageRef = {
  path: string;
  url: string;
};

export type GeneratedFile = {
  /** Output path, such as `news/page/2/index.html`. No leading slash. */
  path: string;
  /**
   * Take the place of a page the site already has at this path, such as a
   * crawled list page. Without it, a path the site has is a build error.
   */
  replaces?: boolean;
  body: string | Uint8Array;
  contentType?: string;
};

export type GenerateContext<S> = HookContext<S> & {
  index: SiteIndex;
  changed: ChangedSet;
  /** Read a source file as text, or null when it does not exist. */
  readFile(path: string): string | null;
};

export type EdgeRule =
  | {
      kind: "redirect";
      /**
       * A path. `*` matches any run of characters, slashes included, and each
       * one is `$1`, `$2`, and so on in `to`. A `?name=value` suffix also
       * requires those query parameters.
       */
      from: string;
      to: string;
      status?: 301 | 302 | 307 | 308;
      /** Carry the visitor's query string over to the target. */
      keepQuery?: boolean;
    }
  | {
      /** Answer with 410 Gone and the site's `410.html`. `from` follows the redirect pattern rules. */
      kind: "gone";
      from: string;
    }
  | {
      /** Add a header to every response, except on the listed hosts. */
      kind: "response-header";
      name: string;
      value: string;
      unlessHosts?: string[];
    }
  | {
      kind: "rewrite";
      from: string;
      to: string;
    }
  | {
      /**
       * Serve a numbered file for a query string URL. `?offset=24` with a
       * size of 12 is page 3. The URL stays as the visitor typed it.
       */
      kind: "query-rewrite";
      path: string;
      param: string;
      mode: "page" | "offset";
      /** Items per page. Required for `offset`. */
      size?: number;
      /** Target path with `{n}`. Page 1 serves `path` itself. */
      to: string;
    }
  | {
      /**
       * Pass a path through to another origin, such as an app that keeps
       * serving part of the host. `path` is an exact path (`/app`) or a
       * prefix (`/app/*`). The origin's response goes back unchanged.
       */
      kind: "origin";
      path: string;
      /** `https://app.example.com`, with an optional port and no path. */
      origin: string;
    };

/**
 * A rule on the visitor's host name, checked in the browser. `in` and `out`
 * are exact names or names with `*` for any run of characters, such as
 * `*.example.com`. The host must match `in`, when given, and not match `out`.
 */
export type HostRule = {
  in?: string[];
  out?: string[];
};

export type ClientModule = {
  id: string;
  /**
   * Module source, already in browser form. The build writes it under
   * `/_flagstage/m/`. Give `source` or `entry`.
   */
  source?: string;
  /**
   * Absolute path of a module file. The build bundles it, with its imports,
   * into one file. A file with no imports is copied as it is.
   */
  entry?: string;
  /** The module waits until the visitor has granted this category. */
  consent: ConsentCategory;
  /** Run when the page loads, when the browser is idle, or when `selector` is on screen. */
  when?: "load" | "idle" | "visible";
  selector?: string;
  /** The module runs only on a host that passes every rule. */
  hosts?: HostRule[];
  /**
   * The module runs only on a page that lists it. A page lists the modules that
   * apply to it in `<meta name="flagstage:scope" content="id id">`, where an id
   * is `pluginId/moduleId`, so a build can leave a module off the pages it is
   * not for.
   */
  scoped?: boolean;
  /** Passed to the module's default export. */
  config?: Json;
};

/** What a route handler can use. Secrets are never part of the build or the page. */
export type RouteContext<S> = {
  settings: S;
  site: SiteInfo;
  /** This site's value of a secret the plugin declared, or undefined when none is set. */
  secret(name: string): Promise<string | undefined>;
  fetch: typeof fetch;
};

type RouteBase = {
  /** Unique within the plugin. */
  id: string;
  /**
   * Path under the plugin's route prefix. `:name` matches one segment.
   * For example `scores/:event`.
   */
  path: string;
  methods?: Array<"GET" | "POST">;
};

/**
 * Forward a request to a fixed upstream. Path parameters are encoded and
 * placed into `upstream`. The visitor cannot change the host, and the
 * secret headers are added on the server.
 */
export type ProxyRoute = RouteBase & {
  kind: "proxy";
  /** `https://api.example.com/scores/{event}`. `{name}` fills from the path. */
  upstream: string;
  /** Which query parameters to forward. Default none. */
  query?: "all" | string[];
  /**
   * Headers to send. A string is sent as it is. `{ secret: "name" }` reads a
   * secret the plugin declared. Use `Origin` here for an API that only
   * accepts the production origin.
   */
  headers?: Record<string, string | { secret: string }>;
  /** Public cache time for the response. Default 0. */
  cacheSeconds?: number;
  timeoutMs?: number;
};

export type HandlerRoute<S> = RouteBase & {
  kind: "handler";
  handle(
    request: Request,
    params: Record<string, string>,
    ctx: RouteContext<S>
  ): Promise<Response> | Response;
};

export type PluginRoute<S = unknown> = ProxyRoute | HandlerRoute<S>;

export type SecretSpec = {
  description: string;
  /** The plugin's routes answer 503 until the site owner sets it. Default true. */
  required?: boolean;
};

export type AgentTool = {
  name: string;
  description: string;
  /** JSON schema for the input. */
  input: object;
  run(call: AgentToolCall): AgentToolResult;
};

export type AgentToolCall<S = unknown> = {
  input: unknown;
  /** The plugin's settings for this site. */
  settings: S;
  /**
   * Replace the plugin's settings. The host checks them with the plugin's
   * schema and records them as set by a person, so a re-import keeps them.
   */
  setSettings(next: Record<string, unknown>): void;
  /** Read a site file as text, or null. */
  read(path: string): string | null;
  /** Write a site file. The write is part of the edit. */
  write(path: string, text: string): void;
  /** Paths in the site that match a glob such as `news/**`. */
  list(glob?: string): string[];
};

export type AgentToolResult = {
  body: unknown;
  /** Files the call wrote. Listed so the edit knows what changed. */
  files?: string[];
  error?: string;
};

export type PluginSkill = {
  /** Folder name under `.flagstage/skills/`. The registry prefixes it with `plugin-`. */
  slug: string;
  name: string;
  description: string;
  body: string;
};

export type AdminTab = {
  id: string;
  label: string;
  /**
   * Name of a view the app renders. Omit it to get the generated settings form.
   * The app maps a view name to a page. Forms uses `forms-submissions`.
   */
  view?: string;
};

export type AdminPage = {
  description?: string;
  tabs?: AdminTab[];
  /** Permission needed to open the page. Defaults to `site.read`. */
  read?: string;
  /** Permission needed to change settings. Defaults to `site.edit`. */
  manage?: string;
};

/** A page as discovery sees it. The same shape for every import source. */
export type DiscoverPage = {
  /** Path of the page file, such as `news/index.html`. */
  path: string;
  /** Where the page came from, when the importer knows. */
  url?: string;
  /** Rendered HTML. */
  html: string;
  /** Optional structured data from the source. */
  source?: SourceData;
};

export type DiscoverContext = {
  /** Id of the importer that produced the pages, such as `wordpress`. */
  importer: string;
  sourceUrl?: string;
  siteId?: string;
  /** The plugin's settings defaults. */
  defaults: unknown;
  /** The plugin's settings in the site's current `plugins.json`, when it has an entry. */
  existing?: unknown;
};

/**
 * Part of a page a plugin wants to replace.
 * `range` is a character range in `page.html`. `entry` names a structured
 * source entry, such as a Contentful entry id, when there is no HTML to cut.
 */
export type Region =
  | { kind: "range"; start: number; end: number }
  | { kind: "entry"; id: string; type?: string; field?: string };

export type DiscoverClaim = {
  /** 0 to 1. Below the import's minimum, the claim is dropped. */
  confidence: number;
  /** What to replace. Omit it for a claim about the whole page or site. */
  region?: Region | null;
  /** Settings this finding implies. Merged by `importHints`. */
  config?: Record<string, unknown>;
  /**
   * What to put where the region was. A directive such as
   * `<!--#embed provider="youtube" id="abc" -->`. Applies to `range` regions.
   */
  replacement?: string;
  /** One line for the import report. */
  evidence?: string;
  /** A name for what was found, such as `youtube` or `numbered-pager`. */
  label?: string;
};

export type DiscoverResult = DiscoverClaim | DiscoverClaim[] | null | undefined;

/** A claim after the framework has attached the plugin and page. */
export type Claim = DiscoverClaim & {
  plugin: string;
  page: string;
};

export type ImportHintContext = {
  importer: string;
  sourceUrl?: string;
  siteId?: string;
  defaults: unknown;
  /** Paths of every page in the import. */
  paths: readonly string[];
  /** Read one page's HTML. Use it for measurements across pages. */
  readPage(path: string): string | null;
  /** The plugin's settings for this site from before the import, when it had an entry. */
  existing?: Record<string, unknown>;
  /** Who set `existing`: an earlier import, or a person. */
  existingSource?: "import" | "manual";
};

export type ImportHint = {
  /** Turn the plugin on for this site. Default true. */
  enabled?: boolean;
  /** A patch over the plugin's defaults. Checked with the plugin's settings schema. */
  settings?: Record<string, unknown>;
  /**
   * `settings` add to `existing` without changing what a person set, so they
   * are applied to a person's entry too. That entry keeps its `source` and `enabled`.
   */
  merge?: boolean;
  /** Extra note for the import report. */
  note?: string;
};

/** What a publish hook can use. It runs on the server after a site's live files are updated. */
export type PublishContext<S> = HookContext<S> & {
  /** Read a file of the snapshot that just went live. Null when it has none. */
  readFile(path: string): Promise<Uint8Array | null>;
  /** This site's value of a secret the plugin declared, or undefined when none is set. */
  secret(name: string): Promise<string | undefined>;
  fetch: typeof fetch;
  /** What this hook returned as `state` the last time it ran for the site. */
  state: unknown;
  /** A line for the server log. Never log a secret. */
  log(message: string): void;
};

export type PublishResult = {
  /** Kept for the site and handed back as `ctx.state` on the next publish. */
  state?: unknown;
  /** One line for the plugin's page. */
  summary?: string;
  /** Marks the run as failed. `state` is still kept, so a retry can continue. */
  error?: string;
};

export type PluginHooks<S> = {
  /** Facts this plugin adds to a page's index record. Runs for each public page. */
  index?(
    page: { path: string; html: string; facts: PageFacts },
    ctx: HookContext<S>
  ): Record<string, unknown> | null | undefined;
  /** Files built from the whole index. Listing pages, sitemaps, feeds, search data. */
  generate?(ctx: GenerateContext<S>): GeneratedFile[];
  /** Rewrite one page's HTML in the build output. Does not see other pages. */
  transform?(html: string, page: PageRef, ctx: TransformContext<S>): string;
  /**
   * Output path patterns `generate` may write over a page the site has, with
   * `{n}`, `{section}`, and `{tag}` as wildcards. The publish check treats a
   * crawled page at one of them as replaced, not lost.
   */
  claimedPaths?(ctx: HookContext<S> & { readFile(path: string): string | null }): string[];
  /**
   * Runs after a snapshot goes live, on the server, with the site's secrets.
   * Push records to a third party here. A throw or an `error` is recorded on
   * the plugin's page and does not undo the publish. The next publish runs it again.
   */
  publish?(ctx: PublishContext<S>): Promise<PublishResult | void> | PublishResult | void;
  /** Redirects and rewrites the host should apply. */
  edge?(
    ctx: HookContext<S> & { index: SiteIndex; readFile(path: string): string | null }
  ): EdgeRule[];
  /**
   * Categories granted before the visitor chooses. Leave a category out to
   * keep it off until consent. A category is on by default only if every
   * plugin that names it says so.
   */
  consentDefaults?(ctx: HookContext<S>): Partial<Record<ConsentCategory, boolean>>;
  /** Server routes served from the app, such as a proxy to a partner API. */
  routes?(ctx: HookContext<S>): Array<PluginRoute<S>>;
  /** Browser modules. One loader runs them, after consent. */
  client?(ctx: HookContext<S>): ClientModule[];
  /** Tools the editor can call. */
  agentTools?(ctx: HookContext<S>): AgentTool[];
  /** Skills written into the site when the plugin is on. */
  skills?(ctx: HookContext<S>): PluginSkill[];
  adminPage?: AdminPage;
  /** Does this page, or part of it, belong to this plugin? */
  discover?(page: DiscoverPage, ctx: DiscoverContext): DiscoverResult;
  /** Turn the accepted claims into this plugin's config for the site. */
  importHints?(claims: Claim[], ctx: ImportHintContext): ImportHint | null | undefined;
};

export type PluginDefinition<T extends z.ZodTypeAny = z.ZodTypeAny> = {
  /**
   * The plugin API this plugin was written for. Leave it out to mean the
   * current one. A host refuses a plugin written for a newer major version.
   */
  apiVersion?: number;
  /** Lowercase letters, digits, and dashes. */
  id: string;
  label: string;
  description?: string;
  /** Bumped when `discover` learns something new. Re-imports compare it. */
  version?: string;
  settings: T;
  /**
   * Server-side secrets by name, such as an admin API key. A site owner enters
   * each one in the plugin's admin page. It is stored encrypted for that site
   * and read only by the plugin's routes. It never enters a snapshot, a build,
   * a page, or a response to a browser. A key that is meant to be public, like
   * a search-only key, is an ordinary setting instead.
   */
  secrets?: Record<string, SecretSpec>;
  /** Is the plugin on for a site that has no entry for it? Default false. */
  defaultEnabled?: boolean;
  /** Wins a conflict with another plugin over the same region. Default 0. */
  priority?: number;
  hooks?: PluginHooks<z.output<T>>;
};

export type Plugin = {
  id: string;
  label: string;
  description: string;
  version: string;
  settings: z.ZodTypeAny;
  apiVersion: number;
  secrets: Record<string, SecretSpec>;
  defaultEnabled: boolean;
  priority: number;
  hooks: PluginHooks<unknown>;
};
