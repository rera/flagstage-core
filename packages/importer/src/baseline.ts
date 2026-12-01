import {
  BASELINE_PATH,
  COVERED_PATH,
  coverPaths,
  inventoryHtml,
  inventoryPages,
  isContentPage,
  listingMatcher,
  serializeBaselinePage,
  serializeBaselineParts,
  serializeCovered,
  type SerializedBaselinePage
} from "@flagstage/sitebuild";

import { PLUGINS_PATH, pluginClaimedPaths } from "@flagstage/plugins";

import type { CapturedFile, ImportResult, RedirectRule } from "./types";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** HTML the importer returned, before shared blocks are pulled into includes. */
export function originalPages(
  files: Array<{ path: string; body: Uint8Array }>
): Array<{ path: string; html: string }> {
  const pages: Array<{ path: string; html: string }> = [];
  for (const file of files) {
    if (!isContentPage(file.path)) continue;
    try {
      pages.push({ path: file.path, html: decoder.decode(file.body) });
    } catch {
      // A page that is not UTF-8 is still stored. It has no text inventory.
    }
  }
  return pages;
}

/** The inventory of the pages as imported, written the way the baseline file holds it. */
export type OriginalInventory = SerializedBaselinePage[];

/**
 * The text, links, and images of each page the importer returned, one page at
 * a time, in the form the baseline file stores them. A caller that keeps this
 * in place of the pages themselves can let the pages go before the baseline is
 * written, and holds the baseline's own bytes rather than the text of every
 * page as strings.
 */
export function inventoryOriginals(
  files: Array<{ path: string; body: Uint8Array }>
): OriginalInventory {
  const pages: OriginalInventory = [];
  for (const file of files) {
    if (!isContentPage(file.path)) continue;
    let html: string;
    try {
      html = decoder.decode(file.body);
    } catch {
      continue;
    }
    pages.push(serializeBaselinePage({ path: file.path, ...inventoryHtml(html) }));
  }
  return pages.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Record the original text, links, and images, and which pages a generated
 * listing or a 301 is allowed to replace. Publish reads this file.
 */
export function addBaseline<T extends { pages: CapturedFile[]; redirects: RedirectRule[] }>(
  result: T,
  originals: Array<{ path: string; html: string }>
): T {
  return addInventoryBaseline(result, inventoryPages(originals).map(serializeBaselinePage));
}

/** {@link addBaseline} for pages already inventoried by {@link inventoryOriginals}. */
export function addInventoryBaseline<
  T extends { pages: CapturedFile[]; redirects: RedirectRule[] }
>(result: T, inventory: OriginalInventory): T {
  const kept = new Set(result.pages.map((file) => file.path));
  const listings = result.pages.find((file) => file.path === ".flagstage/listings.json");
  let listingsJson: string | null = null;
  if (listings) {
    try {
      listingsJson = decoder.decode(listings.body);
    } catch {
      listingsJson = null;
    }
  }
  const pluginsFile = result.pages.find((file) => file.path === PLUGINS_PATH);
  let pluginsJson: string | null = null;
  if (pluginsFile) {
    try {
      pluginsJson = decoder.decode(pluginsFile.body);
    } catch {
      pluginsJson = null;
    }
  }
  const readSource = (path: string): string | null => {
    const file = result.pages.find((item) => item.path === path);
    if (!file) return null;
    try {
      return decoder.decode(file.body);
    } catch {
      return null;
    }
  };
  const generated = listingMatcher(listingsJson, pluginClaimedPaths(pluginsJson, readSource));
  const removed = inventory
    .map((page) => page.path)
    .filter((path) => !kept.has(path) || generated(path));
  const covered = coverPaths(
    inventory.map((page) => page.path),
    removed,
    result.redirects
  );
  const files: CapturedFile[] = [
    {
      path: BASELINE_PATH,
      body: serializeBaselineParts(inventory, covered),
      contentType: "application/json"
    },
    {
      path: COVERED_PATH,
      body: encoder.encode(serializeCovered({ version: 1, pages: [], covered })),
      contentType: "application/json"
    }
  ];
  return {
    ...result,
    pages: [
      ...result.pages.filter((item) => item.path !== BASELINE_PATH && item.path !== COVERED_PATH),
      ...files
    ]
  };
}

export function withImportBaseline(
  result: ImportResult,
  importedPages: CapturedFile[]
): ImportResult {
  return addInventoryBaseline(result, inventoryOriginals(importedPages));
}
