import type { Region } from "./types";
import { readAttributes } from "./facts";

/**
 * An importer that meets a feature it does not implement (a player, a form,
 * a list of links) leaves an empty element in the page and names it:
 *
 * ```html
 * <div data-flagstage-area="video:abc" data-flagstage-kind="video"
 *      data-flagstage-config="{&quot;provider&quot;:&quot;youtube&quot;,&quot;id&quot;:&quot;x1&quot;}"></div>
 * ```
 *
 * A plugin's `discover` finds these with {@link findAreas} and claims the
 * kinds it handles, so an importer never has to know which plugin that is.
 */
export const AREA_ATTRIBUTE = "data-flagstage-area";

export type Area = {
  /** Stable id of the area. */
  id: string;
  /** What the importer saw: `video`, `form`, `related`, and so on. */
  kind: string;
  /** What the importer knew about it. Data only, never trusted markup. */
  config: Record<string, unknown>;
  /** The whole element, in `page.html`. */
  region: Extract<Region, { kind: "range" }>;
  /** What is inside the element. */
  inner: string;
};

const OPEN =
  /<(div|aside|span|section)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*>/gi;
const RAW_TEXT = /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

function maskRawText(html: string): string {
  return html.replace(RAW_TEXT, (value) => value.replace(/[^\r\n]/g, " "));
}

function parseConfig(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function closeOf(html: string, tag: string, from: number): { start: number; end: number } | null {
  const token = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  token.lastIndex = from;
  let depth = 1;
  for (let match = token.exec(html); match; match = token.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return { start: match.index, end: match.index + match[0].length };
  }
  return null;
}

/** Every area element in `html`, outermost first. Pass `kinds` to keep only those. */
export function findAreas(html: string, kinds?: readonly string[]): Area[] {
  if (!html.includes(AREA_ATTRIBUTE)) return [];
  const found: Area[] = [];
  const scanned = maskRawText(html);
  const open = new RegExp(OPEN.source, OPEN.flags);
  for (let match = open.exec(scanned); match; match = open.exec(scanned)) {
    const attrs = readAttributes(match[2] ?? "");
    const id = attrs.get(AREA_ATTRIBUTE);
    if (!id) continue;
    const innerStart = open.lastIndex;
    const close = closeOf(scanned, match[1] ?? "div", innerStart);
    if (!close) continue;
    open.lastIndex = close.end;
    const kind = attrs.get("data-flagstage-kind") ?? "";
    if (kinds && !kinds.includes(kind)) continue;
    found.push({
      id,
      kind,
      config: parseConfig(attrs.get("data-flagstage-config")),
      region: { kind: "range", start: match.index, end: close.end },
      inner: html.slice(innerStart, close.start)
    });
  }
  return found;
}
