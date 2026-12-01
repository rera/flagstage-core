import { escapeHtml, readAttributes } from "../facts";

import { canonicalEmbedUrl, isGenericTitle, legacyEmbedUrl, providerForUrl } from "./providers";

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
 * directive names no address a visitor could be sent to. A title that only
 * names the service's player, as an iframe's often does, is left out so the
 * title from oEmbed is used.
 */
export function readEmbedDirective(attrs: string): EmbedRequest | null {
  const read = readAttributes(attrs);
  const written = (read.get("title") ?? "").trim();
  const given = read.get("url");
  const url =
    given !== undefined
      ? canonicalEmbedUrl(given)
      : legacyEmbedUrl(read.get("provider") ?? "", read.get("id") ?? "");
  if (!url) return null;
  const title = isGenericTitle(written, providerForUrl(url)) ? "" : written;
  return { url, title };
}
