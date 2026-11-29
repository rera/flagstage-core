import { ORIGIN_ROUTES_PLUGIN_ID } from "./builtin/origin-routes";
import { REDIRECTS_PLUGIN_ID } from "./builtin/redirects";
import type { PluginsFile } from "./config";
import { parseOrigin, validOriginPath } from "./edge";
import {
  addRules,
  formatRule,
  makeRule,
  parseRuleLine,
  parseRuleLines,
  unsupportedOnEdge,
  type RedirectRule
} from "./redirect-rules";

/**
 * The Domains page edits the settings of two built-in plugins, Origin routes
 * and Redirects. These helpers hold the rules for changing those settings and
 * for telling a draft from what is live, so the page and the tests share them.
 */

export const MAX_ORIGIN_ROUTES = 16;

export type OriginRoute = { path: string; origin: string; enabled: boolean };

export type ChangeState = "applied" | "pending";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The routes in a plugin's raw settings. An entry that is not a route is left out. */
export function readRoutes(settings: unknown): OriginRoute[] {
  const list = isRecord(settings) && Array.isArray(settings.routes) ? settings.routes : [];
  const routes: OriginRoute[] = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.path !== "string" || typeof item.origin !== "string") {
      continue;
    }
    routes.push({
      path: item.path,
      origin: item.origin,
      enabled: item.enabled !== false
    });
  }
  return routes;
}

/** Settings with the routes replaced. Every other key stays. */
export function withRoutes(
  settings: Record<string, unknown> | undefined,
  routes: readonly OriginRoute[]
): Record<string, unknown> {
  return {
    ...settings,
    routes: routes.map((route) =>
      route.enabled
        ? { path: route.path, origin: route.origin }
        : { path: route.path, origin: route.origin, enabled: false }
    )
  };
}

/** Check one route and return it as it is stored, or say what is wrong. */
export function checkRoute(input: { path: string; origin: string }): OriginRoute | string {
  const path = input.path.trim();
  if (!validOriginPath(path)) {
    return "Use an exact path such as /app, or a prefix such as /app/*, with at least one segment.";
  }
  const origin = parseOrigin(input.origin.trim());
  if (!origin) {
    return "Use an address such as https://app.example.com, with no path. http works for localhost only.";
  }
  return { path, origin: origin.origin, enabled: true };
}

export function addRoute(
  routes: readonly OriginRoute[],
  input: { path: string; origin: string }
): OriginRoute[] | string {
  const route = checkRoute(input);
  if (typeof route === "string") return route;
  if (routes.some((item) => item.path === route.path)) {
    return `${route.path} already has a route. Edit it instead.`;
  }
  if (routes.length >= MAX_ORIGIN_ROUTES) {
    return `A site can have ${MAX_ORIGIN_ROUTES} routes. Delete one first.`;
  }
  return [...routes, route];
}

export function updateRoute(
  routes: readonly OriginRoute[],
  path: string,
  input: { path: string; origin: string }
): OriginRoute[] | string {
  const index = routes.findIndex((item) => item.path === path);
  const current = routes[index];
  if (!current) return `${path} is no longer a route. Reload and try again.`;
  const route = checkRoute(input);
  if (typeof route === "string") return route;
  if (routes.some((item, at) => at !== index && item.path === route.path)) {
    return `${route.path} already has a route.`;
  }
  return routes.map((item, at) => (at === index ? { ...route, enabled: current.enabled } : item));
}

export function setRouteEnabled(
  routes: readonly OriginRoute[],
  path: string,
  enabled: boolean
): OriginRoute[] | string {
  if (!routes.some((item) => item.path === path)) {
    return `${path} is no longer a route. Reload and try again.`;
  }
  return routes.map((item) => (item.path === path ? { ...item, enabled } : item));
}

export function removeRoute(routes: readonly OriginRoute[], path: string): OriginRoute[] | string {
  if (!routes.some((item) => item.path === path)) {
    return `${path} is no longer a route. Reload and try again.`;
  }
  return routes.filter((item) => item.path !== path);
}

function sameRoute(left: OriginRoute, right: OriginRoute): boolean {
  return left.path === right.path && left.origin === right.origin && left.enabled === right.enabled;
}

/**
 * Each draft route with whether the live site has it as it is, and the routes
 * the live site has that the draft dropped. With no live site, nothing is live.
 */
export function routeChanges(
  draft: readonly OriginRoute[],
  live: readonly OriginRoute[] | null
): {
  rows: Array<OriginRoute & { state: ChangeState }>;
  removed: OriginRoute[];
} {
  const liveRoutes = live ?? [];
  return {
    rows: draft.map((route) => ({
      ...route,
      state: liveRoutes.some((item) => sameRoute(item, route)) ? "applied" : "pending"
    })),
    removed: liveRoutes.filter((item) => !draft.some((route) => route.path === item.path))
  };
}

export type RedirectInput = { from: string; to: string; status: number };

export type RedirectRow = {
  /** The line as stored, which names the row when it is edited or deleted. */
  line: string;
  rule: RedirectRule;
  /** Why the CloudFront adapter would not apply it, or null. */
  edgeProblem: string | null;
};

/** The rules in a list of lines. Comments and blank lines are not rows. */
export function redirectRows(lines: readonly string[]): RedirectRow[] {
  const rows: RedirectRow[] = [];
  for (const line of lines) {
    const rule = parseRuleLine(line);
    if (rule === null || typeof rule === "string") continue;
    rows.push({ line, rule, edgeProblem: unsupportedOnEdge(rule) });
  }
  return rows;
}

function checkRedirect(input: RedirectInput, edge: boolean): RedirectRule | string {
  const rule = makeRule(input.from, input.to, input.status);
  if (typeof rule === "string") return rule;
  if (edge) {
    const problem = unsupportedOnEdge(rule);
    if (problem) return problem;
  }
  return rule;
}

function sameAddress(left: string, right: string): boolean {
  const trim = (value: string) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
  return trim(left) === trim(right);
}

/** Add one rule after the lines already there. Comments and other lines are kept as they are. */
export function addRedirect(
  lines: readonly string[],
  input: RedirectInput,
  options: { edge?: boolean } = {}
): string[] | string {
  const rule = checkRedirect(input, options.edge === true);
  if (typeof rule === "string") return rule;
  if (parseRuleLines(lines).rules.some((item) => sameAddress(item.from, rule.from))) {
    return `${rule.from} already has a redirect. Edit it instead.`;
  }
  const next = addRules(lines, [rule]);
  if (next.length === lines.length) {
    return `${rule.from} would loop back to itself through another redirect.`;
  }
  return next;
}

/** Replace the rule on one stored line. */
export function replaceRedirect(
  lines: readonly string[],
  line: string,
  input: RedirectInput,
  options: { edge?: boolean } = {}
): string[] | string {
  const index = lines.indexOf(line);
  if (index === -1) return "That redirect changed. Reload and try again.";
  const rule = checkRedirect(input, options.edge === true);
  if (typeof rule === "string") return rule;
  const others = lines.filter((_, at) => at !== index);
  if (parseRuleLines(others).rules.some((item) => sameAddress(item.from, rule.from))) {
    return `${rule.from} already has a redirect.`;
  }
  return lines.map((item, at) => (at === index ? formatRule(rule) : item));
}

export function removeRedirect(lines: readonly string[], line: string): string[] | string {
  const index = lines.indexOf(line);
  if (index === -1) return "That redirect changed. Reload and try again.";
  return lines.filter((_, at) => at !== index);
}

/** Add redirects from a pasted map. Lines that do not parse stop the whole paste. */
export function addRedirects(
  lines: readonly string[],
  pasted: readonly string[],
  options: { edge?: boolean } = {}
): string[] | string {
  const { rules, errors } = parseRuleLines(pasted);
  const first = errors[0];
  if (first) return `Line ${first.line}: ${first.message}`;
  if (rules.length === 0) return "Paste at least one redirect.";
  if (options.edge) {
    for (const rule of rules) {
      const problem = unsupportedOnEdge(rule);
      if (problem) return problem;
    }
  }
  return addRules(lines, rules);
}

/** Each draft redirect with whether the live site has it as it is, and how many the draft dropped. */
export function redirectChanges(
  draft: readonly string[],
  live: readonly string[] | null
): { rows: Array<RedirectRow & { state: ChangeState }>; removed: number } {
  const liveLines = new Set(redirectRows(live ?? []).map((row) => formatRule(row.rule)));
  const rows = redirectRows(draft).map((row) => ({
    ...row,
    state: liveLines.has(formatRule(row.rule)) ? ("applied" as const) : ("pending" as const)
  }));
  const draftLines = new Set(rows.map((row) => formatRule(row.rule)));
  const removed = [...liveLines].filter((line) => !draftLines.has(line)).length;
  return { rows, removed };
}

export type RedirectOptions = { keepQuery: boolean; slugChanges: boolean; errorPages: boolean };

const OPTION_NAMES = ["keepQuery", "slugChanges", "errorPages"] as const;

/** Each option is on unless the settings turn it off, as the Redirects plugin reads them. */
export function readRedirectOptions(settings: unknown): RedirectOptions {
  const record = isRecord(settings) ? settings : {};
  return {
    keepQuery: record.keepQuery !== false,
    slugChanges: record.slugChanges !== false,
    errorPages: record.errorPages !== false
  };
}

/** The rule lines in a plugin's raw settings, comments included. */
export function readRedirectLines(settings: unknown): string[] {
  const list = isRecord(settings) && Array.isArray(settings.rules) ? settings.rules : [];
  return list.filter((line): line is string => typeof line === "string");
}

export type DomainSummary = {
  routes: ReturnType<typeof routeChanges> & {
    /** Saved, but the plugin entry is switched off, so none of it applies. */
    switchedOff: boolean;
    /** Anything differs from the live site. */
    pending: boolean;
  };
  redirects: ReturnType<typeof redirectChanges> & {
    options: RedirectOptions;
    optionsPending: boolean;
    switchedOff: boolean;
    pending: boolean;
  };
};

/**
 * What the Domains page shows for a site's draft config against its live
 * config. `live` is null while the site has no live snapshot.
 */
export function summarizeDomains(draft: PluginsFile, live: PluginsFile | null): DomainSummary {
  const draftRoutes = draft.plugins[ORIGIN_ROUTES_PLUGIN_ID];
  const draftRedirects = draft.plugins[REDIRECTS_PLUGIN_ID];
  const liveRoutes = live?.plugins[ORIGIN_ROUTES_PLUGIN_ID];
  const liveRedirects = live?.plugins[REDIRECTS_PLUGIN_ID];

  // Both plugins are off by default, so an entry without `enabled` builds nothing.
  const routeRows = readRoutes(draftRoutes?.settings);
  const liveRouteRows = liveRoutes?.enabled === true ? readRoutes(liveRoutes.settings) : [];
  const routes = routeChanges(routeRows, live ? liveRouteRows : null);
  const routesOff = draftRoutes?.enabled !== true && routeRows.length > 0;

  const draftLines = readRedirectLines(draftRedirects?.settings);
  const liveLines =
    liveRedirects?.enabled === true ? readRedirectLines(liveRedirects.settings) : [];
  const redirects = redirectChanges(draftLines, live ? liveLines : null);
  const redirectsOff = draftRedirects?.enabled !== true && redirects.rows.length > 0;
  const options = readRedirectOptions(draftRedirects?.settings);
  const liveOptions = readRedirectOptions(liveRedirects?.settings);
  const optionsPending = OPTION_NAMES.some((name) => options[name] !== liveOptions[name]);

  return {
    routes: {
      ...routes,
      switchedOff: routesOff,
      pending: routesOff
        ? liveRouteRows.length > 0
        : routes.rows.some((row) => row.state === "pending") || routes.removed.length > 0
    },
    redirects: {
      ...redirects,
      options,
      optionsPending,
      switchedOff: redirectsOff,
      pending: redirectsOff
        ? redirectRows(liveLines).length > 0
        : redirects.rows.some((row) => row.state === "pending") ||
          redirects.removed > 0 ||
          optionsPending
    }
  };
}
