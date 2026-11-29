import type { Database } from "@flagstage/db";
import { normalizeHostname, type KeyValueBatch } from "@flagstage/domains";
import {
  EDGE_FILE,
  edgePrefix,
  parseEdgeRules,
  parseOrigin,
  type EdgeRule
} from "@flagstage/plugins";
import { readPublicFile, type BlobStore } from "@flagstage/storage";

import { KVS_LIMITS, RedirectMapError, siteHosts, type RedirectLimits } from "./redirects";

/**
 * Plugin edge rules, compiled into the CloudFront key value store that the
 * viewer-request function reads. Every key belongs to one hostname, so a site's
 * rules cannot reach another site on the same distribution. Each key starts
 * with `@`, which no hostname or redirect key does.
 *
 * - `@e:{host}`: which kinds the host has, as letters from `rpwqo`. With `p`,
 *   the letters are followed by the slash count of the deepest prefix, which
 *   is where the function starts looking prefixes up.
 * - `@r:{host}{path}`: `{status} {target}`. A `q` after the status, as in
 *   `301q`, passes the visitor's query string on to the target.
 * - `@p:{host}{prefix}`: the same for a pattern with one `*` at the end. The
 *   prefix is the path before the `*`, ending in a slash, and `$1` in the
 *   target is the rest of the path.
 * - `@w:{host}{path}`: the target path.
 * - `@q:{host}{path}`: JSON list of query-string rewrites for that path.
 * - `@o:{host}`: JSON list of origin routes, in order.
 */
export const EDGE_KEY_PREFIX = {
  flags: "@e:",
  redirect: "@r:",
  prefix: "@p:",
  rewrite: "@w:",
  query: "@q:",
  origin: "@o:"
} as const;

const ALL_PREFIXES = Object.values(EDGE_KEY_PREFIX);

export type EdgeFlags = "r" | "p" | "w" | "q" | "o";

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** A target whose host a `*` would fill in. A request would never match it, so no key is written. */
function fillsHost(target: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*\$\d/i.test(target);
}

function show(value: string): string {
  return value.length > 80 ? `${value.slice(0, 77)}...` : value;
}

function bytes(value: string): number {
  return Buffer.byteLength(value);
}

type QueryEntry = { p: string; m: "o" | "p"; s?: number; t: string };
type OriginEntry = { p: string; d: string; n: number };

/**
 * The key value pairs for one host. The first rule for a key wins, as it does
 * in `resolveEdge`. An origin that is not `https` cannot be reached from
 * CloudFront, so it stops the publish with a message instead of failing quietly.
 */
export function planEdgeKeys(
  hosts: string[],
  rules: readonly EdgeRule[],
  limits: RedirectLimits = KVS_LIMITS
): Map<string, string> {
  const desired = new Map<string, string>();
  for (const host of hosts) {
    const flags = new Set<EdgeFlags>();
    const queries = new Map<string, QueryEntry[]>();
    const origins: OriginEntry[] = [];
    let deepest = 0;
    const put = (key: string, value: string) => {
      if (desired.has(key)) return;
      if (bytes(key) > limits.maxKeyBytes) {
        throw new RedirectMapError(
          `Publish stopped. The edge rule key "${show(key)}" is ${bytes(key)} bytes. A CloudFront key value store key can be at most ${limits.maxKeyBytes} bytes.`
        );
      }
      if (bytes(value) > limits.maxValueBytes) {
        throw new RedirectMapError(
          `Publish stopped. The edge rule for ${show(key)} is ${bytes(value)} bytes. A CloudFront key value store value can be at most ${limits.maxValueBytes} bytes (1 KB).`
        );
      }
      desired.set(key, value);
    };
    for (const rule of rules) {
      // The function looks redirects up by exact path or by a prefix with one
      // trailing wildcard, so other patterns and query conditions would only
      // be keys that never match.
      if (rule.kind === "gone" || rule.kind === "response-header") continue;
      if (rule.kind === "redirect" && rule.from.includes("?")) continue;
      if (rule.kind === "redirect" && rule.from.includes("*")) {
        if (edgePrefix(rule.from) === null || fillsHost(rule.to)) continue;
      }
      // A request path always starts with "/". Without it, the host and the
      // path would run together and could spell another hostname's key.
      if (
        rule.kind !== "origin" &&
        !(rule.kind === "query-rewrite" ? rule.path : rule.from).startsWith("/")
      ) {
        continue;
      }
      if (rule.kind === "redirect") {
        const value = `${rule.status ?? 301}${rule.keepQuery ? "q" : ""} ${rule.to}`;
        const prefix = edgePrefix(rule.from);
        if (prefix !== null) {
          flags.add("p");
          deepest = Math.max(deepest, prefix.split("/").length - 1);
          put(`${EDGE_KEY_PREFIX.prefix}${host}${prefix}`, value);
        } else {
          flags.add("r");
          put(`${EDGE_KEY_PREFIX.redirect}${host}${trimSlash(rule.from)}`, value);
        }
      } else if (rule.kind === "rewrite") {
        flags.add("w");
        put(`${EDGE_KEY_PREFIX.rewrite}${host}${trimSlash(rule.from)}`, rule.to);
      } else if (rule.kind === "query-rewrite") {
        flags.add("q");
        const path = trimSlash(rule.path);
        const list = queries.get(path) ?? [];
        list.push({
          p: rule.param,
          m: rule.mode === "offset" ? "o" : "p",
          ...(rule.mode === "offset" ? { s: rule.size } : {}),
          t: rule.to
        });
        queries.set(path, list);
      } else if (rule.kind === "origin") {
        const parsed = parseOrigin(rule.origin);
        if (!parsed || parsed.protocol !== "https") {
          throw new RedirectMapError(
            `Publish stopped. The origin route for ${show(rule.path)} points at ${show(rule.origin)}. CloudFront reaches an origin over https, so use an https address.`
          );
        }
        flags.add("o");
        origins.push({ p: rule.path, d: parsed.hostname, n: parsed.port });
      }
    }
    for (const [path, list] of queries) {
      put(`${EDGE_KEY_PREFIX.query}${host}${path}`, JSON.stringify(list));
    }
    if (origins.length > 0) put(`${EDGE_KEY_PREFIX.origin}${host}`, JSON.stringify(origins));
    if (flags.size > 0) {
      put(`${EDGE_KEY_PREFIX.flags}${host}`, `${[...flags].sort().join("")}${deepest || ""}`);
    }
  }
  let total = 0;
  for (const [key, value] of desired) total += bytes(key) + bytes(value);
  if (total > limits.maxStoreBytes) {
    throw new RedirectMapError(
      `Publish stopped. This site's edge rules use ${total} bytes. A CloudFront key value store can hold ${limits.maxStoreBytes} bytes (5 MB), shared with every site.`
    );
  }
  return desired;
}

function ownedBy(key: string, hosts: string[]): boolean {
  for (const prefix of ALL_PREFIXES) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    return hosts.some((host) => rest === host || rest.startsWith(`${host}/`));
  }
  return false;
}

/** Read the edge rules a snapshot's build wrote at a prefix. No file means no rules. */
export async function readEdgeRules(store: BlobStore, prefix: string): Promise<EdgeRule[]> {
  const base = prefix.endsWith("/") ? prefix : `${prefix}/`;
  const object = await store.get(`${base}${EDGE_FILE}`);
  return object ? parseEdgeRules(new TextDecoder().decode(object.body)) : [];
}

/**
 * Check a snapshot's edge rules against the key and value limits for every
 * hostname of the site. Call it before the live pointer moves, so a site whose
 * rules do not fit stays on its old live tree. Does not call the store.
 */
export async function assertEdgeRulesFit(input: {
  db: Database;
  blob: BlobStore;
  siteId: string;
  host: string;
  storagePrefix: string;
  limits?: RedirectLimits;
}): Promise<void> {
  const object = await readPublicFile(input.blob, input.storagePrefix, `/${EDGE_FILE}`);
  const rules = object ? parseEdgeRules(new TextDecoder().decode(object.body)) : [];
  planEdgeKeys(
    await siteHosts(input.db, input.siteId, input.host),
    rules,
    input.limits ?? KVS_LIMITS
  );
}

/**
 * Replace one site's edge keys with the rules in its live tree, and delete the
 * keys of its hostnames that no rule produces any more. Other hostnames, hostname
 * prefix keys, and redirect keys are left alone.
 */
export async function publishEdgeRules(input: {
  hosts: string[];
  rules: readonly EdgeRule[];
  store: KeyValueBatch;
  limits?: RedirectLimits;
}): Promise<void> {
  const limits = input.limits ?? KVS_LIMITS;
  const hosts = input.hosts.map((host) => normalizeHostname(host)).filter(Boolean);
  const desired = planEdgeKeys(hosts, input.rules, limits);
  const current = await input.store.list();
  const owned = current.filter((entry) => ownedBy(entry.key, hosts));
  const ownedBytes = owned.reduce(
    (total, entry) => total + bytes(entry.key) + bytes(entry.value),
    0
  );
  let desiredBytes = 0;
  for (const [key, value] of desired) desiredBytes += bytes(key) + bytes(value);
  const projected = Math.max(0, (await input.store.size()) - ownedBytes) + desiredBytes;
  if (projected > limits.maxStoreBytes) {
    throw new RedirectMapError(
      `Publish stopped. Writing this site's edge rules would make the CloudFront key value store ${projected} bytes. The store can hold ${limits.maxStoreBytes} bytes (5 MB).`
    );
  }
  const currentMap = new Map(owned.map((entry) => [entry.key, entry.value]));
  const puts = [...desired]
    .filter(([key, value]) => currentMap.get(key) !== value)
    .map(([key, value]) => ({ key, value }));
  const deletes = owned.filter((entry) => !desired.has(entry.key)).map((entry) => entry.key);
  if (puts.length === 0 && deletes.length === 0) return;
  await input.store.update({ puts, deletes });
}

/**
 * Compile the edge rules in a site's live tree into the key value store, for the
 * site's hostname and its custom domains. Call it after the live tree and the
 * hostname prefix are in place.
 */
export async function syncEdgeRules(input: {
  db: Database;
  blob: BlobStore;
  siteId: string;
  host: string;
  prefix: string;
  store: KeyValueBatch;
  limits?: RedirectLimits;
}): Promise<void> {
  await publishEdgeRules({
    hosts: await siteHosts(input.db, input.siteId, input.host),
    rules: await readEdgeRules(input.blob, input.prefix),
    store: input.store,
    limits: input.limits
  });
}
