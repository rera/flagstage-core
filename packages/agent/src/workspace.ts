import {
  blobKey,
  hashBytes,
  mapLimit,
  SOURCE_CONCURRENCY,
  type BlobStore,
  type SourceEntry,
  type SourceManifest
} from "@flagstage/storage";

import { pathMatchesGlob } from "./site-tools/html";

/**
 * A site with at most this many pages is handed to the editor whole, as it
 * always was. Above it the editor starts with the pages the request names and
 * brings the rest in as it reads them.
 */
export const FULL_WORKSPACE_PAGES = 200;

/** Most pages loaded because the request names them. */
const MENTION_LIMIT = 25;
/** Stylesheets and scripts small enough to load up front, so a style change can find them. */
const STYLE_FILE_LIMIT = 100;
const STYLE_FILE_BYTES = 200_000;

/** The snapshot the editor starts from, readable one file at a time. */
export type WorkspaceSource = {
  entries: ReadonlyMap<string, SourceEntry>;
  read(path: string): Promise<Uint8Array | null>;
};

export function workspaceSource(store: BlobStore, manifest: SourceManifest): WorkspaceSource {
  const entries = new Map(Object.entries(manifest.files));
  return {
    entries,
    async read(path) {
      const entry = entries.get(path);
      if (!entry) return null;
      const object = await store.get(blobKey(manifest.blobs, entry.hash));
      if (!object) throw new Error(`Snapshot object is missing: ${path}`);
      if (hashBytes(object.body) !== entry.hash) {
        throw new Error(`Snapshot object does not match its hash: ${path}`);
      }
      return object.body;
    }
  };
}

export async function stageFiles(
  source: WorkspaceSource,
  paths: readonly string[]
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  await mapLimit(paths, SOURCE_CONCURRENCY, async (path) => {
    const body = await source.read(path);
    if (body) files.set(path, body);
  });
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function isHtml(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

/** A page the edit tools look at: not a fragment, a template, or the editor's own files. */
export function isToolPage(path: string): boolean {
  if (!isHtml(path)) return false;
  if (path.startsWith("_inc/") || path.startsWith("_templates/")) return false;
  const directories = path.split("/").slice(0, -1);
  return !directories.some(
    (part) => part === ".flagstage" || part === ".opencode" || part === "node_modules"
  );
}

function isCore(path: string): boolean {
  return (
    path.startsWith("_inc/") ||
    path.startsWith("_templates/") ||
    path.startsWith(".flagstage/skills/") ||
    path === ".flagstage/listings.json"
  );
}

/**
 * The files the editor starts with.
 *
 * A small site is loaded whole. A large one gets what every edit needs (the
 * shared fragments, the templates, the skills, the listings config, the home
 * page, and the small stylesheets and scripts) and the pages the request
 * names, by path or by the name of the folder they sit in. Anything else is
 * brought in when the editor asks for it.
 */
export function selectStaged(
  entries: ReadonlyMap<string, SourceEntry>,
  request: string,
  options: { fullBelowPages?: number } = {}
): string[] {
  const paths = [...entries.keys()];
  const pages = paths.filter(isToolPage);

  // A one-page site can still have gigabytes of media.
  const sizes = [...entries.values()].map((entry) => entry.size);
  if (
    pages.length <= (options.fullBelowPages ?? FULL_WORKSPACE_PAGES) &&
    sizes.every((size) => size < 5 * 1024 * 1024) &&
    sizes.reduce((sum, size) => sum + size, 0) <= 32 * 1024 * 1024
  )
    return paths;
  const staged = new Set<string>();
  let styles = 0;
  for (const path of paths) {
    if (isCore(path)) staged.add(path);
    else if (/\.(css|js|mjs)$/i.test(path) && styles < STYLE_FILE_LIMIT) {
      if ((entries.get(path)?.size ?? 0) <= STYLE_FILE_BYTES) {
        staged.add(path);
        styles += 1;
      }
    }
  }
  if (entries.has("index.html")) staged.add("index.html");
  for (const page of mentionedPages(pages, request)) staged.add(page);
  return [...staged].sort();
}

function namesFor(page: string): string[] {
  const names = [page.toLowerCase()];
  if (page.endsWith("/index.html")) names.push(page.slice(0, -"/index.html".length).toLowerCase());
  else names.push(page.replace(/\.html?$/i, "").toLowerCase());
  return names;
}

function mentionedPages(pages: readonly string[], request: string): string[] {
  const byName = new Map<string, string[]>();
  for (const page of pages) {
    for (const name of namesFor(page)) {
      if (!name) continue;
      const list = byName.get(name) ?? [];
      list.push(page);
      byName.set(name, list);
    }
  }
  const found: string[] = [];
  for (const token of request.toLowerCase().match(/[a-z0-9_\-./~%]+/g) ?? []) {
    const name = token.replace(/^\/+/, "").replace(/[/.]+$/, "");
    for (const page of byName.get(name) ?? []) {
      if (!found.includes(page)) found.push(page);
      if (found.length >= MENTION_LIMIT) return found;
    }
  }
  return found;
}

/**
 * The files a tool call has to look at, from its arguments. Each tool reads
 * whatever it matches in the directory, so these are the pages to bring in
 * before it runs. A tool with no `glob` looks at every page.
 */
export function pathsForTool(
  name: string,
  input: unknown,
  entries: ReadonlyMap<string, SourceEntry>
): string[] {
  const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const glob = typeof args.glob === "string" && args.glob.trim() ? args.glob : undefined;
  const matching = () =>
    [...entries.keys()].filter(
      (path) => isToolPage(path) && (!glob || pathMatchesGlob(path, glob))
    );
  if (name === "read_page" || name === "edit_include") {
    const path = typeof args.path === "string" ? args.path.replace(/^\/+/, "") : "";
    return path && entries.has(path) ? [path] : [];
  }
  if (name === "find_pages" || name === "set_meta" || name === "retag") return matching();
  if (name === "replace_text" || name === "list_links") {
    return args.scope === "includes" ? [] : matching();
  }
  return [];
}
