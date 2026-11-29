import type { EdgeRule } from "./types";

export const EDGE_FILE = "_flagstage/edge.json";

export type EdgeAction =
  | { type: "redirect"; to: string; status: 301 | 302 | 307 | 308 }
  | { type: "rewrite"; path: string };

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
      (rule.status === undefined || [301, 302, 307, 308].includes(rule.status as number))
    );
  }
  if (rule.kind === "rewrite") {
    return typeof rule.from === "string" && typeof rule.to === "string";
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
    if (rule.kind === "redirect" && samePath(rule.from, pathname)) {
      return { type: "redirect", to: rule.to, status: rule.status ?? 301 };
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
