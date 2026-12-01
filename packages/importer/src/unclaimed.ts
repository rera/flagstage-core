import { detached, findAreas, type Claim, type DiscoverPage } from "@flagstage/plugins";

import type { FidelityItem } from "./types";

/**
 * Area markers that no plugin claimed, one fidelity row each. An importer
 * leaves a marker where it met a feature it does not implement; a plugin that
 * claims a range overlapping the marker has taken it. What is left is what
 * the report must say was not carried over.
 *
 * A marker that repeats across pages (an area from a shared template) is one
 * row, naming the first page and how many more carry it.
 */
export function unclaimedAreas(
  pages: readonly DiscoverPage[],
  claims: readonly Claim[]
): FidelityItem[] {
  const claimed = new Map<string, Array<{ start: number; end: number }>>();
  for (const claim of claims) {
    if (claim.region?.kind !== "range") continue;
    const list = claimed.get(claim.page) ?? [];
    list.push({ start: claim.region.start, end: claim.region.end });
    claimed.set(claim.page, list);
  }
  const rows = new Map<string, { page: string; kind: string; more: number }>();
  for (const page of pages) {
    const taken = claimed.get(page.path) ?? [];
    for (const area of findAreas(page.html)) {
      const { start, end } = area.region;
      if (taken.some((range) => range.start < end && start < range.end)) continue;
      const key = `${area.kind}|${area.id}`;
      const row = rows.get(key);
      if (row) row.more += 1;
      // The rows outlive the page the area was read from.
      else rows.set(key, { page: page.path, kind: detached(area.kind), more: 0 });
    }
  }
  return [...rows.entries()].map(([key, row]) => ({
    page: row.page,
    kind: row.kind,
    detail:
      `No plugin took the ${row.kind} area ${key.slice(row.kind.length + 1)}, so it stays in the page as a marker` +
      (row.more > 0 ? ` (and on ${row.more} more pages).` : ".")
  }));
}
