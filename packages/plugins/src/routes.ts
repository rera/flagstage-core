import type { SecretResolver } from "./secrets";
import type { HandlerRoute, Plugin, PluginRoute, ProxyRoute, SiteInfo } from "./types";

export const ROUTE_PREFIX = "p";
const MAX_BODY_BYTES = 1_000_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

export class PluginRouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginRouteError";
  }
}

/**
 * Where a plugin route is served: on the app origin, under the site and
 * plugin ids. A client module builds its URLs with this.
 */
export function routeUrl(
  site: SiteInfo,
  pluginId: string,
  path: string,
  query?: Record<string, string>
): string {
  if (!site.appOrigin || !site.siteId) {
    throw new PluginRouteError("A route URL needs the site id and the app origin.");
  }
  const base = `${site.appOrigin.replace(/\/+$/, "")}/${ROUTE_PREFIX}/${encodeURIComponent(site.siteId)}/${encodeURIComponent(pluginId)}/${path.replace(/^\/+/, "")}`;
  const search = query ? new URLSearchParams(query).toString() : "";
  return search ? `${base}?${search}` : base;
}

/** Check a plugin's routes. Throws on the first problem, naming the route. */
export function validateRoutes(
  plugin: Pick<Plugin, "id" | "secrets">,
  routes: PluginRoute[]
): void {
  const ids = new Set<string>();
  for (const route of routes) {
    const where = `Plugin "${plugin.id}" route "${route.id}"`;
    if (!/^[a-z][a-z0-9-]*$/.test(route.id)) throw new PluginRouteError(`${where}: bad id.`);
    if (ids.has(route.id)) throw new PluginRouteError(`${where}: duplicate id.`);
    ids.add(route.id);
    const segments = splitPath(route.path);
    if (segments.length === 0 || segments.some((part) => part === "." || part === "..")) {
      throw new PluginRouteError(`${where}: path must be one or more safe segments.`);
    }
    if (route.kind === "proxy") validateProxy(where, plugin, route, segments);
  }
}

function validateProxy(
  where: string,
  plugin: Pick<Plugin, "secrets">,
  route: ProxyRoute,
  segments: string[]
): void {
  let upstream: URL;
  try {
    upstream = new URL(route.upstream.replace(/\{[a-z][a-z0-9_]*\}/gi, "x"));
  } catch {
    throw new PluginRouteError(`${where}: upstream is not a URL.`);
  }
  const local = upstream.hostname === "localhost" || upstream.hostname === "127.0.0.1";
  if (upstream.protocol !== "https:" && !(upstream.protocol === "http:" && local)) {
    throw new PluginRouteError(`${where}: upstream must be https.`);
  }
  if (upstream.username || upstream.password) {
    throw new PluginRouteError(`${where}: upstream must not carry credentials.`);
  }
  if (/^[a-z]+:\/\/[^/?#]*[{}]/i.test(route.upstream)) {
    throw new PluginRouteError(`${where}: the upstream host cannot depend on the request.`);
  }
  if (
    route.timeoutMs !== undefined &&
    (!Number.isInteger(route.timeoutMs) || route.timeoutMs <= 0)
  ) {
    throw new PluginRouteError(`${where}: timeout must be a positive whole number.`);
  }
  if (
    route.cacheSeconds !== undefined &&
    (!Number.isInteger(route.cacheSeconds) || route.cacheSeconds < 0)
  ) {
    throw new PluginRouteError(`${where}: cache duration must be a non-negative whole number.`);
  }
  const names = new Set(
    segments.filter((part) => part.startsWith(":")).map((part) => part.slice(1))
  );
  for (const match of route.upstream.matchAll(/\{([a-z][a-z0-9_]*)\}/gi)) {
    if (!names.has(match[1] ?? "")) {
      throw new PluginRouteError(
        `${where}: upstream uses {${match[1]}}, which the path does not have.`
      );
    }
  }
  for (const value of Object.values(route.headers ?? {})) {
    if (typeof value !== "string" && !hasOwn(plugin.secrets, value.secret)) {
      throw new PluginRouteError(
        `${where}: header uses secret "${value.secret}", which the plugin did not declare.`
      );
    }
  }
}

function splitPath(path: string): string[] {
  return path.split("/").filter((part) => part !== "");
}

/** Match a request path to a route. Returns the route and its parameters. */
export function matchRoute<S>(
  routes: Array<PluginRoute<S>>,
  method: string,
  path: string
): { route: PluginRoute<S>; params: Record<string, string> } | "method" | null {
  const parts = splitPath(path);
  let methodMismatch = false;
  for (const route of routes) {
    const pattern = splitPath(route.path);
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let index = 0; index < pattern.length; index += 1) {
      const want = pattern[index] ?? "";
      const got = parts[index] ?? "";
      if (want.startsWith(":")) {
        let decoded: string;
        try {
          decoded = decodeURIComponent(got);
        } catch {
          ok = false;
          break;
        }
        if (decoded === "." || decoded === "..") {
          ok = false;
          break;
        }
        params[want.slice(1)] = decoded;
      } else if (want !== got) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const methods = route.methods ?? ["GET"];
    if (!methods.includes(method.toUpperCase() as "GET" | "POST")) {
      methodMismatch = true;
      continue;
    }
    return { route, params };
  }
  return methodMismatch ? "method" : null;
}

export type RouteRequest = {
  plugin: Plugin;
  /** The plugin's settings for the site, already checked. */
  settings: unknown;
  site: SiteInfo;
  routes: PluginRoute[];
  request: Request;
  /** Path after `/p/{siteId}/{pluginId}/`. */
  path: string;
  /** Where this site's secrets come from. A route that needs one answers 503 without it. */
  secrets: SecretResolver;
  fetch?: typeof fetch;
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

/**
 * Run one plugin route. Pure of any web framework: the app passes a
 * `Request` and sends back the `Response`. Authorization, CORS, and rate
 * limits belong to the caller.
 */
export async function runPluginRoute(input: RouteRequest): Promise<Response> {
  const matched = matchRoute(input.routes, input.request.method, input.path);
  if (matched === null) return json(404, { error: "Not found." });
  if (matched === "method") return json(405, { error: "Method not allowed." });
  const resolvedSecrets = new Map<string, Promise<string | undefined>>();
  const secret = (name: string) => {
    if (!hasOwn(input.plugin.secrets, name) || !input.site.siteId) {
      return Promise.resolve(undefined);
    }
    const found = resolvedSecrets.get(name);
    if (found) return found;
    const pending = Promise.resolve(input.secrets(input.site.siteId, input.plugin.id, name));
    resolvedSecrets.set(name, pending);
    return pending;
  };
  const doFetch = input.fetch ?? fetch;
  const { route, params } = matched;
  const required = Object.entries(input.plugin.secrets)
    .filter(([, spec]) => spec.required !== false)
    .map(([name]) => name);
  if ((await Promise.all(required.map(secret))).some((value) => value === undefined)) {
    return json(503, { error: "This plugin is not configured on the server." });
  }
  if (route.kind === "handler") {
    return (route as HandlerRoute<unknown>).handle(input.request, params, {
      settings: input.settings,
      site: input.site,
      secret,
      fetch: doFetch
    });
  }
  return runProxy(route, params, input, secret, doFetch);
}

async function runProxy(
  route: ProxyRoute,
  params: Record<string, string>,
  input: RouteRequest,
  secret: (name: string) => Promise<string | undefined>,
  doFetch: typeof fetch
): Promise<Response> {
  const upstream = new URL(
    route.upstream.replace(/\{([a-z][a-z0-9_]*)\}/gi, (_whole, name: string) =>
      encodeURIComponent(params[name] ?? "")
    )
  );
  const incoming = new URL(input.request.url).searchParams;
  if (route.query === "all") {
    for (const [key, value] of incoming) upstream.searchParams.append(key, value);
  } else if (Array.isArray(route.query)) {
    for (const key of route.query) {
      for (const value of incoming.getAll(key)) upstream.searchParams.append(key, value);
    }
  }
  const headers = new Headers({ accept: input.request.headers.get("accept") ?? "*/*" });
  for (const [name, value] of Object.entries(route.headers ?? {})) {
    if (typeof value === "string") {
      headers.set(name, value);
      continue;
    }
    const resolved = await secret(value.secret);
    if (resolved === undefined) {
      if (input.plugin.secrets[value.secret]?.required === false) continue;
      return json(503, { error: "This plugin is not configured on the server." });
    }
    headers.set(name, resolved);
  }
  const body = input.request.method === "POST" ? await readBody(input.request) : undefined;
  if (body === null) return json(413, { error: "The request body was too large." });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), route.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await doFetch(upstream, {
      method: input.request.method,
      headers,
      body,
      redirect: "error",
      signal: controller.signal
    });
    const bytes = await readBody(response);
    if (bytes === null) return json(502, { error: "The upstream answer was too large." });
    const out = new Headers();
    const type = response.headers.get("content-type");
    if (type) out.set("content-type", type);
    if (response.ok && (route.cacheSeconds ?? 0) > 0) {
      out.set("cache-control", `public, max-age=${route.cacheSeconds}`);
    } else {
      out.set("cache-control", "no-store");
    }
    return new Response(bytes, { status: response.status, headers: out });
  } catch {
    return json(502, { error: "The upstream did not answer." });
  } finally {
    clearTimeout(timer);
  }
}

async function readBody(message: Request | Response): Promise<Uint8Array<ArrayBuffer> | null> {
  const length = message.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > MAX_BODY_BYTES) return null;
  if (!message.body) return new Uint8Array();
  const reader = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
