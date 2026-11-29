function samePath(left, right) {
  const trim = (value) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
  return trim(left) === trim(right);
}

export function edgeAction(rules, pathname, query) {
  for (const rule of rules) {
    if (rule.kind === "redirect" && samePath(rule.from, pathname)) {
      return { redirect: rule.to, status: rule.status ?? 301 };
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
