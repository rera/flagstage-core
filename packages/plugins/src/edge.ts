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
