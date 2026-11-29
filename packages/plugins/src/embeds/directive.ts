import { escapeHtml, readAttributes } from "../facts";

import { canonicalEmbedUrl, legacyEmbedUrl } from "./providers";

/** `<!--#embed url="https://..." title="..." -->`, the line a site writes where an embed goes. */
export const EMBED_DIRECTIVE = /<!--#embed\s+([^>]*?)-->/g;

export function embedDirective(url: string, title: string): string {
  const name = title ? ` title="${escapeHtml(title)}"` : "";
  return `<!--#embed url="${escapeHtml(url)}"${name} -->`;
}

export type EmbedRequest = { url: string; title: string };

/**
 * What a directive asks for. It names the address with `url`. The older
 * `provider` and `id` pair is still read, for YouTube and Vimeo. Null when the
 * directive names no address a visitor could be sent to.
 */
export function readEmbedDirective(attrs: string): EmbedRequest | null {
  const read = readAttributes(attrs);
  const title = (read.get("title") ?? "").trim();
  const given = read.get("url");
  if (given !== undefined) {
    const url = canonicalEmbedUrl(given);
    return url ? { url, title } : null;
  }
  const url = legacyEmbedUrl(read.get("provider") ?? "", read.get("id") ?? "");
  return url ? { url, title } : null;
}
