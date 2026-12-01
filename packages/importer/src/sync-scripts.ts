import { detached, syncThirdPartyScripts, type Claim, type DiscoverPage } from "@flagstage/plugins";

import type { FidelityItem } from "./types";

const MAX_ROWS = 200;

/**
 * Third-party scripts the import left in a page that load in place. They run
 * before the visitor can choose, and the Tags plugin cannot move them without
 * risking the scripts after them, so a person has to look at each one. A script
 * on many pages is one row, naming the first page and how many more carry it.
 */
export function syncScripts(
  pages: readonly DiscoverPage[],
  claims: readonly Claim[],
  sourceUrl: string | undefined
): FidelityItem[] {
  const claimed = new Map<string, Array<{ start: number; end: number }>>();
  for (const claim of claims) {
    if (claim.region?.kind !== "range") continue;
    const list = claimed.get(claim.page) ?? [];
    list.push({ start: claim.region.start, end: claim.region.end });
    claimed.set(claim.page, list);
  }
  const rows = new Map<string, { page: string; host: string; src: string; more: number }>();
  const ordered = [...pages].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const page of ordered) {
    const taken = claimed.get(page.path) ?? [];
    const here = new Set<string>();
    for (const script of syncThirdPartyScripts(page.html, sourceUrl)) {
      if (taken.some((range) => range.start < script.end && script.start < range.end)) continue;
      if (here.has(script.src)) continue;
      here.add(script.src);
      const row = rows.get(script.src);
      if (row) row.more += 1;
      else {
        // The rows outlive the page they were read from, so they must not point into it.
        const src = detached(script.src);
        rows.set(src, { page: page.path, host: detached(script.host), src, more: 0 });
      }
    }
  }
  return [...rows.values()].slice(0, MAX_ROWS).map((row) => ({
    page: row.page,
    kind: "sync-script",
    detail:
      `The script ${row.src} from ${row.host} loads in the page without waiting, so it runs before the visitor chooses on consent. It stays in the page` +
      (row.more > 0 ? `, as it does on ${row.more} more pages` : "") +
      ". Review it, and add it as a tag if it tracks visitors."
  }));
}
