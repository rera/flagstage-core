import {
  PLUGINS_PATH,
  detectPageMoves,
  followsMoves,
  isHtmlPath,
  publicUrl,
  redirectsAfterMoves
} from "@flagstage/plugins";
import type { WorkspaceSource } from "./workspace";

const PRIVATE = new Set(["_inc", "_templates", ".flagstage"]);
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function isPage(path: string): boolean {
  return isHtmlPath(path) && !PRIVATE.has(path.split("/")[0] ?? "");
}

type Delta = { upserts: Map<string, Uint8Array>; removals: string[] };

/**
 * Add a 301 to the site's Redirects settings for each page an edit moved to a
 * new address, when the plugin is on. The rule is part of the same snapshot as
 * the move, so it is versioned, previewed, published, and undone with it.
 * A page the edit writes at an address that had a redirect takes the address
 * back: the redirect is dropped.
 */
export async function withMoveRedirects<T extends Delta>(
  changes: T,
  source: WorkspaceSource
): Promise<T> {
  const configBytes = changes.upserts.get(PLUGINS_PATH) ?? (await source.read(PLUGINS_PATH));
  const configText = configBytes ? decoder.decode(configBytes) : null;
  if (!followsMoves(configText)) return changes;
  const added = [...changes.upserts].filter(([path]) => isPage(path) && !source.entries.has(path));
  if (added.length === 0) return changes;
  const gone: Array<{ path: string; html: string }> = [];
  for (const path of changes.removals.filter(isPage)) {
    const body = await source.read(path);
    if (body) gone.push({ path, html: decoder.decode(body) });
  }
  const moves = detectPageMoves(
    gone,
    added.map(([path, body]) => ({ path, html: decoder.decode(body) }))
  );
  const next = redirectsAfterMoves(
    configText,
    moves,
    added.map(([path]) => publicUrl(path))
  );
  if (next === null) return changes;
  const upserts = new Map(changes.upserts);
  upserts.set(PLUGINS_PATH, encoder.encode(next));
  return { ...changes, upserts };
}
