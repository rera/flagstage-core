import type { EdgeRule } from "./types";

export const EDGE_FILE = "_flagstage/edge.json";

export type EdgeAction =
  | { type: "redirect"; to: string; status: 301 | 302 | 307 | 308 }
  | { type: "rewrite"; path: string }
  | { type: "gone" };

export type EdgeFile = { version: 1; rules: EdgeRule[] };

export function serializeEdgeRules(rules: readonly EdgeRule[]): string {
  const file: EdgeFile = { version: 1, rules: [...rules] };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export function parseEdgeRules(text: string): EdgeRule[] {
  try {
    const parsed = JSON.parse(text) as Partial<EdgeFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.rules)) return [];
    return parsed.rules.filter(isRule);
  } catch {
    return [];
  }
}

function isRule(value: unknown): value is EdgeRule {
  if (typeof value !== "object" || value === null) return false;
  const rule = value as Record<string, unknown>;
  if (rule.kind === "redirect") {
    return (
      typeof rule.from === "string" &&
      typeof rule.to === "string" &&
      (rule.status === undefined || [301, 302, 307, 308].includes(rule.status as number)) &&
      (rule.keepQuery === undefined || typeof rule.keepQuery === "boolean")
    );
  }
  if (rule.kind === "rewrite") {
    return typeof rule.from === "string" && typeof rule.to === "string";
  }
  if (rule.kind === "gone") return typeof rule.from === "string";
  if (rule.kind === "response-header") {
    return (
      typeof rule.name === "string" &&
      /^[A-Za-z][A-Za-z0-9-]*$/.test(rule.name) &&
      typeof rule.value === "string" &&
      !/[\r\n]/.test(rule.value) &&
      (rule.unlessHosts === undefined ||
        (Array.isArray(rule.unlessHosts) &&
          rule.unlessHosts.every((host) => typeof host === "string")))
    );
  }
  if (rule.kind === "origin") {
    return (
      typeof rule.path === "string" &&
      typeof rule.origin === "string" &&
      validOriginPath(rule.path) &&
      parseOrigin(rule.origin) !== null
    );
  }
  if (rule.kind === "query-rewrite") {
    return (
      typeof rule.path === "string" &&
      typeof rule.param === "string" &&
      (rule.mode === "offset" || rule.mode === "page") &&
      typeof rule.to === "string" &&
      (rule.mode === "page" || (Number.isInteger(rule.size) && Number(rule.size) > 0))
    );
  }
  return false;
}

const PATTERN_CHARS = /^[A-Za-z0-9._~%!$&'()+,;=:@/-]+$/;

/**
 * An origin route path is an exact path (`/app`) or a prefix (`/app/*`). It
 * names at least one segment, so a route cannot take over the whole host.
 */
export function validOriginPath(path: string): boolean {
  const base = path.endsWith("/*") ? path.slice(0, -2) : path;
  if (!base.startsWith("/") || base.length < 2 || base.endsWith("/")) return false;
  if (!PATTERN_CHARS.test(base) || base.includes("//")) return false;
  return !base.split("/").some((segment) => segment === "." || segment === "..");
}

export type ParsedOrigin = {
  /** `https://app.example.com:8443`, lowercase, no trailing slash. */
  origin: string;
  hostname: string;
  port: number;
  protocol: "https" | "http";
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DNS_NAME =
  /^(?!\d+(\.\d+)*$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * An origin is a scheme, a host, and an optional port. `https` needs a DNS
 * name. `http` is for `localhost`, so a route can be tried on a development
 * machine. Anything with credentials, a path, or a query is not an origin.
 */
export function parseOrigin(value: string): ParsedOrigin | null {
  if (!/^https?:\/\/[^/?#@\s]+\/?$/i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const protocol = url.protocol === "https:" ? "https" : "http";
  const local = LOCAL_HOSTS.has(url.hostname);
  if (protocol === "http" && !local) return null;
  if (protocol === "https" && !local && !DNS_NAME.test(url.hostname)) return null;
  const port = url.port ? Number.parseInt(url.port, 10) : protocol === "https" ? 443 : 80;
  return { origin: url.origin, hostname: url.hostname, port, protocol };
}

/** Whether an origin route's path pattern covers a request path. */
export function matchesOriginPath(pattern: string, pathname: string): boolean {
  if (pattern.endsWith("/*")) return pathname.startsWith(pattern.slice(0, -1));
  return pathname === pattern;
}

/** The first origin route that covers a path. Origin routes win over every other rule. */
export function resolveOrigin(
  rules: readonly EdgeRule[],
  pathname: string
): Extract<EdgeRule, { kind: "origin" }> | null {
  for (const rule of rules) {
    if (rule.kind === "origin" && matchesOriginPath(rule.path, pathname)) return rule;
  }
  return null;
}

function samePath(left: string, right: string): boolean {
  const trim = (value: string) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
  return trim(left) === trim(right);
}

type Pattern = {
  /** Literal runs between the `*`s. One entry means there is no wildcard. */
  literals: string[];
  conditions: Array<[string, string]>;
};

const patterns = new Map<string, Pattern>();

function patternFor(from: string): Pattern {
  let hit = patterns.get(from);
  if (!hit) {
    const at = from.indexOf("?");
    const path = at === -1 ? from : from.slice(0, at);
    const search = at === -1 ? "" : from.slice(at + 1);
    hit = { literals: path.split("*"), conditions: [...new URLSearchParams(search)] };
    if (patterns.size > 20_000) patterns.clear();
    patterns.set(from, hit);
  }
  return hit;
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Match a path against a rule's `from`, as the host sent it or percent-decoded.
 * Returns what each `*` matched, or null. A `*` takes the shortest run that
 * lets the rest match. Each literal is searched for once, so a long path
 * cannot stall a request.
 */
function matchFrom(
  from: string,
  pathname: string,
  query: URLSearchParams
): { captures: string[]; used: string[] } | null {
  const plain = decoded(pathname);
  return (
    matchPath(from, pathname, query) ?? (plain === pathname ? null : matchPath(from, plain, query))
  );
}

function matchPath(
  from: string,
  pathname: string,
  query: URLSearchParams
): { captures: string[]; used: string[] } | null {
  const pattern = patternFor(from);
  for (const [name, value] of pattern.conditions) {
    if (query.get(name) !== value) return null;
  }
  const used = pattern.conditions.map(([name]) => name);
  const [first = "", ...rest] = pattern.literals;
  if (rest.length === 0) return samePath(first, pathname) ? { captures: [], used } : null;
  const last = rest[rest.length - 1] ?? "";
  const end = pathname.length - last.length;
  if (!pathname.startsWith(first) || end < first.length || !pathname.endsWith(last)) return null;
  const captures: string[] = [];
  let position = first.length;
  for (const literal of rest.slice(0, -1)) {
    const found = pathname.indexOf(literal, position);
    if (found === -1 || found + literal.length > end) return null;
    captures.push(pathname.slice(position, found));
    position = found + literal.length;
  }
  captures.push(pathname.slice(position, end));
  return { captures, used };
}

function expandTarget(
  template: string,
  captures: readonly string[],
  extra: string,
  keepQuery: boolean
): string {
  let target = template.replace(
    /\$(\d)/g,
    (_whole, digit: string) => captures[Number(digit) - 1] ?? ""
  );
  target = target.replace(/[^\x21-\x7e]/g, (char) => encodeURIComponent(char));
  if (template.startsWith("/") && !template.startsWith("//")) {
    target = target.replace(/^[/\\]{2,}/, "/");
  }
  if (keepQuery && extra) target += `${target.includes("?") ? "&" : "?"}${extra}`;
  return target;
}

/** What a star matched may fill in the path of a target on another host, never change the host. */
function keepsHost(template: string, target: string): boolean {
  if (!template.includes("$") || !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(template)) return true;
  const base = "http://flagstage.invalid";
  try {
    return new URL(target, base).host === new URL(template.replace(/\$\d/g, ""), base).host;
  } catch {
    return false;
  }
}

/**
 * Headers the rules add to a response for a host. A rule with `unlessHosts`
 * leaves out the hosts it names. `host` is lowercase and has no port.
 */
export function edgeHeaders(rules: readonly EdgeRule[], host: string): Record<string, string> {
  const name = host.toLowerCase().replace(/:\d+$/, "");
  const out: Record<string, string> = {};
  for (const rule of rules) {
    if (rule.kind !== "response-header") continue;
    if (rule.unlessHosts?.some((other) => other.toLowerCase() === name)) continue;
    out[rule.name] = rule.value;
  }
  return out;
}

/**
 * What a host should do with one request, given the rules a build emitted.
 * The first rule that applies wins. `null` means serve the path as it is.
 * A hosting layer that cannot run this (a static origin with a fixed
 * function) compiles the same rules into its own form.
 */
export function resolveEdge(
  rules: readonly EdgeRule[],
  pathname: string,
  query: URLSearchParams
): EdgeAction | null {
  for (const rule of rules) {
    if (rule.kind === "redirect" || rule.kind === "gone") {
      const hit = matchFrom(rule.from, pathname, query);
      if (!hit) continue;
      if (rule.kind === "gone") return { type: "gone" };
      const forwarded = new URLSearchParams(query);
      for (const name of hit.used) forwarded.delete(name);
      const to = expandTarget(rule.to, hit.captures, forwarded.toString(), rule.keepQuery === true);
      if (!keepsHost(rule.to, to)) continue;
      return { type: "redirect", to, status: rule.status ?? 301 };
    }
    if (rule.kind === "rewrite" && samePath(rule.from, pathname)) {
      return { type: "rewrite", path: rule.to };
    }
    if (rule.kind === "query-rewrite" && samePath(rule.path, pathname)) {
      const raw = query.get(rule.param);
      if (raw === null || !/^\d{1,9}$/.test(raw)) continue;
      const value = Number.parseInt(raw, 10);
      let page: number;
      if (rule.mode === "page") page = value;
      else {
        const size = rule.size ?? 0;
        if (!Number.isInteger(size) || size < 1) continue;
        if (value % size !== 0) {
          const aligned = Math.floor(value / size) * size;
          const normalized = new URLSearchParams(query);
          if (aligned === 0) normalized.delete(rule.param);
          else normalized.set(rule.param, String(aligned));
          const search = normalized.toString();
          return {
            type: "redirect",
            to: search ? `${pathname}?${search}` : pathname,
            status: 301
          };
        }
        page = Math.floor(value / size) + 1;
      }
      if (page <= 1) continue;
      return { type: "rewrite", path: rule.to.replaceAll("{n}", String(page)) };
    }
  }
  return null;
}
