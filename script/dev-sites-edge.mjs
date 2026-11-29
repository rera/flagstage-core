function samePath(left, right) {
  const trim = (value) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
  return trim(left) === trim(right);
}

const patterns = new Map();

function patternFor(from) {
  let hit = patterns.get(from);
  if (!hit) {
    const at = from.indexOf("?");
    const path = at === -1 ? from : from.slice(0, at);
    const search = at === -1 ? "" : from.slice(at + 1);
    hit = { literals: path.split("*"), conditions: [...new URLSearchParams(search)] };
    if (patterns.size > 20000) patterns.clear();
    patterns.set(from, hit);
  }
  return hit;
}

function decoded(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function matchPath(from, pathname, query) {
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
  const captures = [];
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

function matchFrom(from, pathname, query) {
  const plain = decoded(pathname);
  return (
    matchPath(from, pathname, query) ?? (plain === pathname ? null : matchPath(from, plain, query))
  );
}

function expandTarget(template, captures, extra, keepQuery) {
  let target = template.replace(/\$(\d)/g, (_whole, digit) => captures[Number(digit) - 1] ?? "");
  target = target.replace(/[^\x21-\x7e]/g, (char) => encodeURIComponent(char));
  if (template.startsWith("/") && !template.startsWith("//")) {
    target = target.replace(/^[/\\]{2,}/, "/");
  }
  if (keepQuery && extra) target += `${target.includes("?") ? "&" : "?"}${extra}`;
  return target;
}

function keepsHost(template, target) {
  if (!template.includes("$") || !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(template)) return true;
  const base = "http://flagstage.invalid";
  try {
    return new URL(target, base).host === new URL(template.replace(/\$\d/g, ""), base).host;
  } catch {
    return false;
  }
}

export function edgeHeaders(rules, host) {
  const name = host.toLowerCase().replace(/:\d+$/, "");
  const out = {};
  for (const rule of rules) {
    if (rule.kind !== "response-header") continue;
    if (rule.unlessHosts?.some((other) => other.toLowerCase() === name)) continue;
    out[rule.name] = rule.value;
  }
  return out;
}

export function edgeAction(rules, pathname, query) {
  for (const rule of rules) {
    if (rule.kind === "redirect" || rule.kind === "gone") {
      const hit = matchFrom(rule.from, pathname, query);
      if (!hit) continue;
      if (rule.kind === "gone") return { gone: true };
      const forwarded = new URLSearchParams(query);
      for (const name of hit.used) forwarded.delete(name);
      const to = expandTarget(rule.to, hit.captures, forwarded.toString(), rule.keepQuery === true);
      if (!keepsHost(rule.to, to)) continue;
      return { redirect: to, status: rule.status ?? 301 };
    }
    if (rule.kind === "rewrite" && samePath(rule.from, pathname)) {
      return { rewrite: rule.to };
    }
    if (rule.kind !== "query-rewrite" || !samePath(rule.path, pathname)) continue;
    const raw = query.get(rule.param);
    if (raw === null || !/^\d{1,9}$/.test(raw)) continue;
    const value = Number.parseInt(raw, 10);
    let page;
    if (rule.mode === "page") {
      page = value;
    } else {
      const size = rule.size ?? 0;
      if (!Number.isInteger(size) || size < 1) continue;
      if (value % size !== 0) {
        const aligned = Math.floor(value / size) * size;
        const normalized = new URLSearchParams(query);
        if (aligned === 0) normalized.delete(rule.param);
        else normalized.set(rule.param, String(aligned));
        const search = normalized.toString();
        return {
          redirect: search ? `${pathname}?${search}` : pathname,
          status: 301
        };
      }
      page = Math.floor(value / size) + 1;
    }
    if (page <= 1) continue;
    return { rewrite: String(rule.to).replaceAll("{n}", String(page)) };
  }
  return null;
}

function matchesOrigin(pattern, pathname) {
  if (pattern.endsWith("/*")) return pathname.startsWith(pattern.slice(0, -1));
  return pathname === pattern;
}

/** The first origin route that covers a path, or null. Origin routes win over every other rule. */
export function originRoute(rules, pathname) {
  for (const rule of rules) {
    if (rule.kind === "origin" && matchesOrigin(rule.path, pathname)) return rule;
  }
  return null;
}
