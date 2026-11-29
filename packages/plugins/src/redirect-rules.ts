import { createHash } from "node:crypto";

import { decodeEntities, publicUrl } from "./facts";

/** One redirect, or a 410 when `status` is 410 and `to` is empty. */
export type RedirectRule = {
  from: string;
  to: string;
  status: 301 | 302 | 307 | 308 | 410;
};

const STATUSES = new Set([301, 302, 307, 308, 410]);
const MAX_FROM = 512;
const MAX_TO = 1024;
const MAX_WILDCARDS = 5;

/** A rule as one line of the settings list: `from to [status]`, or `from 410`. */
export function formatRule(rule: RedirectRule): string {
  if (rule.status === 410) return `${rule.from} 410`;
  return rule.status === 301 ? `${rule.from} ${rule.to}` : `${rule.from} ${rule.to} ${rule.status}`;
}

function tokens(line: string): string[] {
  if (!line.includes(",")) return line.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i] ?? "";
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"' && current === "") quoted = true;
    else if (char === ",") {
      out.push(current.trim());
      current = "";
    } else current += char;
  }
  out.push(current.trim());
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

function asPath(value: string): string | null {
  const text = value.trim();
  if (text.startsWith("/") && !text.startsWith("//")) return text;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      return `${url.pathname}${url.search}`;
    } catch {
      return null;
    }
  }
  return null;
}

function target(value: string): string | null {
  const text = value.trim();
  if (text.startsWith("/") && !text.startsWith("//") && !text.includes("\\")) return text;
  if (/^https?:\/\/[^\s/]+/i.test(text)) return text;
  return null;
}

/** Check one rule. Returns the rule with its address as a path, or a message saying what is wrong. */
export function makeRule(from: string, to: string, status = 301): RedirectRule | string {
  const path = asPath(from);
  if (!path) return `"${from}" is not a path. Start it with a slash.`;
  if (path.length > MAX_FROM) return `"${path.slice(0, 40)}..." is too long.`;
  if (/[\s#]/.test(path)) return `"${path}" cannot hold spaces or a #.`;
  const stars = path.split("*").length - 1;
  if (stars > MAX_WILDCARDS) return `"${path}" has more than ${MAX_WILDCARDS} wildcards.`;
  if (!STATUSES.has(status))
    return `"${status}" is not a redirect status. Use 301, 302, 307, 308, or 410.`;
  if (status === 410) {
    return { from: path, to: "", status: 410 };
  }
  if (to.trim() === "")
    return `The rule for ${path} needs a target, or 410 to say the page is gone.`;
  const destination = target(to);
  if (!destination) return `"${to}" is not a path or an https address.`;
  if (destination.length > MAX_TO) return `The target of ${path} is too long.`;
  for (const match of destination.matchAll(/\$(\d)/g)) {
    if (Number(match[1]) < 1 || Number(match[1]) > stars) {
      return `${path} uses $${match[1]} but has ${stars} wildcard${stars === 1 ? "" : "s"}.`;
    }
  }
  if (/\$\d/.test(destinationHost(destination))) {
    return `${path} cannot fill in the host of "${to}". Put the * in the path, such as https://example.org/$1.`;
  }
  if (stars === 0 && destination === path) return `${path} redirects to itself.`;
  return { from: path, to: destination, status: status as RedirectRule["status"] };
}

/** The host part of an absolute target, or an empty string for a path. */
function destinationHost(destination: string): string {
  const match = /^https?:\/\/([^/?#]*)/i.exec(destination);
  return match?.[1] ?? "";
}

/**
 * The part of a rule's address before its `*`, when the rule is a single
 * trailing wildcard such as `/old/*`. A CloudFront key value store can only
 * look a prefix up, so this is the one pattern shape it applies.
 */
export function edgePrefix(from: string): string | null {
  const at = from.indexOf("*");
  if (at === -1 || at !== from.length - 1 || !from.endsWith("/*")) return null;
  return from.slice(0, -1);
}

/**
 * Why the CloudFront adapter cannot apply a rule, or null when it can. It
 * applies exact addresses and one trailing wildcard (`/old/*`), with any
 * redirect status and `keepQuery`. Anything else would be accepted on save and
 * then have no effect, so a site on that adapter is told at save time.
 */
export function unsupportedOnEdge(rule: RedirectRule): string | null {
  if (rule.status === 410) {
    return `${rule.from} answers 410. The CloudFront host does not serve a gone page yet, so use a redirect.`;
  }
  if (rule.from.includes("?")) {
    return `${rule.from} matches a query string. The CloudFront host redirects on the path only.`;
  }
  const stars = rule.from.split("*").length - 1;
  if (stars > 0 && edgePrefix(rule.from) === null) {
    return `${rule.from} has a * the CloudFront host cannot apply. Use one * at the end of a path, such as /old/*.`;
  }
  return null;
}

/**
 * Read one line. Returns null for a blank line, a comment, or a CSV header.
 * Commas or spaces separate the fields, so a pasted CSV row works.
 */
export function parseRuleLine(line: string): RedirectRule | string | null {
  const text = line.trim();
  if (text === "" || text.startsWith("#")) return null;
  const parts = tokens(text);
  if (/^(from|source)$/i.test(parts[0] ?? "")) return null;
  const [from = "", second = "", third = ""] = parts;
  if (/^\d{3}$/.test(second) && third === "") return makeRule(from, "", Number(second));
  const status = third === "" ? 301 : Number(third);
  if (!Number.isInteger(status))
    return `"${third}" is not a status. Use 301, 302, 307, 308, or 410.`;
  return makeRule(from, second === "-" ? "" : second, status);
}

export function parseRuleLines(lines: readonly string[]): {
  rules: RedirectRule[];
  errors: Array<{ line: number; message: string }>;
} {
  const rules: RedirectRule[] = [];
  const errors: Array<{ line: number; message: string }> = [];
  lines.forEach((line, index) => {
    const parsed = parseRuleLine(line);
    if (parsed === null) return;
    if (typeof parsed === "string") errors.push({ line: index + 1, message: parsed });
    else rules.push(parsed);
  });
  return { rules, errors };
}

function pick(row: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) if (row[name] !== undefined && row[name] !== null) return row[name];
  return undefined;
}

/**
 * A redirect map from any importer or spreadsheet. Accepts JSON (a list of
 * `{ from, to, status }`, or an object of `"/old": "/new"`) or CSV, one rule per
 * row, with or without a `from,to,status` header. Bad rows are reported and
 * the rest are kept.
 */
export function parseRedirectMap(text: string): {
  rules: RedirectRule[];
  errors: Array<{ line: number; message: string }>;
} {
  const body = text.replace(/^\uFEFF/, "").trim();
  if (body.startsWith("[") || body.startsWith("{")) {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return { rules: [], errors: [{ line: 1, message: "The map is not valid JSON." }] };
    }
    const rows: unknown[] = Array.isArray(json)
      ? json
      : Object.entries(json as Record<string, unknown>).map(([from, to]) => ({ from, to }));
    const rules: RedirectRule[] = [];
    const errors: Array<{ line: number; message: string }> = [];
    rows.forEach((row, index) => {
      const record =
        typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
      const from = pick(record, ["from", "source", "fromPath", "path"]);
      const to = pick(record, ["to", "destination", "toPath", "target"]);
      const code = pick(record, ["status", "statusCode", "code"]);
      const status = code === undefined ? 301 : Number(code);
      const made =
        typeof from === "string"
          ? makeRule(from, typeof to === "string" ? to : "", status)
          : `Entry ${index + 1} has no "from".`;
      if (typeof made === "string") errors.push({ line: index + 1, message: made });
      else rules.push(made);
    });
    return { rules, errors };
  }
  return parseRuleLines(body.split(/\r?\n/));
}

/**
 * The lines of a rule list, with the ones that do not parse reported. With
 * `edge`, a rule the CloudFront adapter cannot apply is reported too.
 */
export function validateRuleLines(
  lines: readonly string[],
  options: { edge?: boolean } = {}
): string | null {
  const first = parseRuleLines(lines).errors[0];
  if (first) return `Rule ${first.line}: ${first.message}`;
  if (!options.edge) return null;
  for (const [index, line] of lines.entries()) {
    const parsed = parseRuleLine(line);
    if (parsed === null || typeof parsed === "string") continue;
    const problem = unsupportedOnEdge(parsed);
    if (problem) return `Rule ${index + 1}: ${problem}`;
  }
  return null;
}

function key(from: string): string {
  const at = from.indexOf("?");
  const path = at === -1 ? from : from.slice(0, at);
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return at === -1 ? trimmed : `${trimmed}${from.slice(at)}`;
}

/**
 * Add rules to a list. A new rule replaces one for the same address. A rule
 * that points at a moved page is pointed at the new address, so a visitor
 * takes one hop. A rule that would send a page to itself, or that starts at
 * an address a page now has (`pagesNow`), is left out.
 */
export function mergeRules(
  existing: readonly string[],
  incoming: readonly RedirectRule[],
  pagesNow: readonly string[] = []
): string[] {
  const kept = parseRuleLines(existing).rules;
  const live = new Set(pagesNow.map(key));
  const byFrom = new Map<string, RedirectRule>();
  /** The rules that point at each address, so a large map merges in linear time. */
  const pointingAt = new Map<string, Set<string>>();
  const unlink = (from: string) => {
    const before = byFrom.get(from);
    if (before && before.status !== 410) pointingAt.get(key(before.to))?.delete(from);
  };
  const put = (from: string, rule: RedirectRule) => {
    unlink(from);
    byFrom.set(from, rule);
    if (rule.status === 410) return;
    const target = key(rule.to);
    const froms = pointingAt.get(target) ?? new Set<string>();
    froms.add(from);
    pointingAt.set(target, froms);
  };
  for (const rule of kept) if (!live.has(key(rule.from))) put(key(rule.from), rule);
  for (const rule of incoming) {
    const from = key(rule.from);
    if (live.has(from)) continue;
    let to = rule.to;
    if (rule.status !== 410) {
      for (let hops = 0; hops < 10; hops += 1) {
        const next = byFrom.get(key(to));
        if (!next || next.status === 410 || next.to === "") break;
        to = next.to;
      }
      if (key(to) === from) continue;
    }
    unlink(from);
    byFrom.delete(from);
    if (rule.status !== 410) {
      for (const name of [...(pointingAt.get(from) ?? [])]) {
        const other = byFrom.get(name);
        if (other) put(name, { ...other, to });
      }
    }
    put(from, { ...rule, to });
  }
  return [...byFrom.values()].map(formatRule);
}

/**
 * Add rules to a list a person wrote without changing it. Every line of
 * `existing` stays as it is, comments included, and a rule for an address it
 * already has is left out. So is a rule from an address a page now has, and
 * one that would loop back to its own address.
 */
export function addRules(
  existing: readonly string[],
  incoming: readonly RedirectRule[],
  pagesNow: readonly string[] = []
): string[] {
  const taken = new Map(parseRuleLines(existing).rules.map((rule) => [key(rule.from), rule]));
  const live = new Set(pagesNow.map(key));
  const added = new Map<string, RedirectRule>();
  const loops = (from: string, to: string) => {
    let at = key(to);
    for (let hops = 0; hops < 10; hops += 1) {
      if (at === from) return true;
      const next = taken.get(at) ?? added.get(at);
      if (!next || next.status === 410) return false;
      at = key(next.to);
    }
    return true;
  };
  for (const rule of incoming) {
    const from = key(rule.from);
    if (taken.has(from) || live.has(from)) continue;
    if (rule.status !== 410 && loops(from, rule.to)) continue;
    added.delete(from);
    added.set(from, rule);
  }
  return [...existing, ...[...added.values()].map(formatRule)];
}

type Signature = { hash: string; title: string; heading: string };

function signature(html: string): Signature {
  const text = (pattern: RegExp) =>
    decodeEntities((pattern.exec(html)?.[1] ?? "").replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  return {
    hash: createHash("sha256").update(html).digest("hex"),
    title: text(/<title\b[^>]*>([\s\S]*?)<\/title>/i),
    heading: text(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)
  };
}

/**
 * Pair pages an edit removed with pages it added that are the same page at a
 * new address: the same bytes, or the same title or first heading, and one
 * match on each side. A page that was deleted, or that is new, has no pair.
 */
export function detectPageMoves(
  removed: ReadonlyArray<{ path: string; html: string }>,
  added: ReadonlyArray<{ path: string; html: string }>
): Array<{ from: string; to: string }> {
  const gone = removed.map((page) => ({ page, sign: signature(page.html) }));
  const fresh = added.map((page) => ({ page, sign: signature(page.html) }));
  const moves: Array<{ from: string; to: string }> = [];
  const used = new Set<string>();
  const same = (a: Signature, b: Signature, level: "hash" | "text") =>
    level === "hash"
      ? a.hash === b.hash
      : (a.title !== "" && a.title === b.title) || (a.heading !== "" && a.heading === b.heading);
  for (const level of ["hash", "text"] as const) {
    for (const old of gone) {
      if (used.has(old.page.path)) continue;
      const matches = fresh.filter(
        (next) => !used.has(next.page.path) && same(old.sign, next.sign, level)
      );
      if (matches.length !== 1) continue;
      const only = matches[0];
      if (!only) continue;
      const rivals = gone.filter(
        (other) => other !== old && !used.has(other.page.path) && same(other.sign, only.sign, level)
      );
      if (rivals.length > 0) continue;
      used.add(old.page.path);
      used.add(only.page.path);
      moves.push({ from: publicUrl(old.page.path), to: publicUrl(only.page.path) });
    }
  }
  return moves;
}
