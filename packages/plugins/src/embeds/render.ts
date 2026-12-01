import { escapeHtml, readAttributes } from "../facts";

import type { ResolvedEmbed } from "./oembed";
import { playerAddress, providerById, providerForUrl, visibleEmbedAddress } from "./providers";

/** Marks the embed a build wrote before publish resolved it. */
export const PENDING_ATTRIBUTE = 'data-embed="link"';

const PENDING = /<div class="fs-embed" data-embed="link"([^>]*)>[\s\S]*?<\/div>/g;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function linkText(url: string, title: string): string {
  if (title) return title;
  const known = providerForUrl(url);
  return known ? `${known.label} link` : hostOf(url);
}

/** A plain link, for an address the site did not allow to embed. */
export function renderPlainLink(url: string, title: string): string {
  return `<a class="fs-embed-link" href="${escapeHtml(visibleEmbedAddress(url))}">${escapeHtml(linkText(url, title))}</a>`;
}

/**
 * What a build writes for an embed: a link to the address, in a marker
 * publish can find. It needs no network, so a preview shows it, and the link
 * stays in the page if publish cannot resolve the address.
 */
export function renderPending(url: string, title: string): string {
  const known = providerForUrl(url);
  const attrs = [
    `data-url="${escapeHtml(url)}"`,
    title ? `data-title="${escapeHtml(title)}"` : "",
    known ? `data-provider="${known.id}"` : ""
  ]
    .filter(Boolean)
    .join(" ");
  return `<div class="fs-embed" ${PENDING_ATTRIBUTE} ${attrs}>${renderPlainLink(url, title)}</div>`;
}

/** The addresses of the embeds in a built page that publish has not resolved yet. */
export function pendingEmbeds(html: string): Array<{ url: string; title: string }> {
  if (!html.includes(PENDING_ATTRIBUTE)) return [];
  const found: Array<{ url: string; title: string }> = [];
  for (const match of html.matchAll(PENDING)) {
    const attrs = readAttributes(match[1] ?? "");
    const url = attrs.get("data-url");
    if (url) found.push({ url, title: attrs.get("data-title") ?? "" });
  }
  return found;
}

export type StoredThumbnail = { path: string; width?: number; height?: number };

export type EmbedView = {
  embed: ResolvedEmbed;
  /** The thumbnail copied into the site, when there is one. */
  thumbnail?: StoredThumbnail;
};

function providerAttr(id: string | null): string {
  return id ? ` data-provider="${escapeHtml(id)}"` : "";
}

function thumbMarkup(thumbnail: StoredThumbnail | undefined): string {
  if (!thumbnail) return "";
  const size =
    thumbnail.width && thumbnail.height
      ? ` width="${thumbnail.width}" height="${thumbnail.height}"`
      : "";
  return `<img class="fs-embed-thumb" src="${escapeHtml(thumbnail.path)}" alt=""${size} loading="lazy" decoding="async">`;
}

/**
 * The published markup for a resolved embed. A service with a player gets a
 * facade: a link with the thumbnail, title and service, and the player's
 * address in `data-src`. No frame is in the page, and nothing loads from the
 * service until the browser module swaps one in when a visitor presses play.
 * Anything else gets a link card with the same parts.
 */
export function renderResolved(
  request: { url: string; title: string },
  view: EmbedView,
  options: { privacy: boolean }
): string {
  const { embed, thumbnail } = view;
  const title = request.title || embed.title;
  const label = title || hostOf(request.url);
  const card =
    `<a class="fs-embed-link" href="${escapeHtml(visibleEmbedAddress(request.url))}">${thumbMarkup(thumbnail)}` +
    `<span class="fs-embed-title">${escapeHtml(label)}</span>` +
    `<span class="fs-embed-provider">${escapeHtml(embed.provider.name)}</span></a>`;
  const player = embed.player;
  if (!player) {
    return `<div class="fs-embed" data-embed="card"${providerAttr(embed.provider.id)}>${card}</div>`;
  }
  const known = embed.provider.id ? providerById(embed.provider.id) : null;
  const src = playerAddress(embed.provider.id, player.src, options.privacy);
  const shape = player.height
    ? `height:${player.height}px`
    : `aspect-ratio:${/^\d{1,5}\/\d{1,5}$/.test(player.ratio ?? "") ? player.ratio : "16/9"}`;
  const autoplay = known?.autoplay ? ` data-autoplay="${escapeHtml(known.autoplay)}"` : "";
  return (
    `<div class="fs-embed" data-embed="facade"${providerAttr(embed.provider.id)} ` +
    `data-title="${escapeHtml(label)}" data-src="${escapeHtml(src)}"${autoplay} style="${shape}">${card}</div>`
  );
}

/** Replace each pending embed in a page. One that `lookup` has nothing for stays as it is. */
export function upgradeEmbeds(
  html: string,
  lookup: (url: string) => EmbedView | null | undefined,
  options: { privacy: boolean }
): string {
  if (!html.includes(PENDING_ATTRIBUTE)) return html;
  let upgraded = false;
  const out = html.replace(PENDING, (whole, rest: string) => {
    const attrs = readAttributes(rest);
    const url = attrs.get("data-url");
    const view = url ? lookup(url) : null;
    if (!url || !view) return whole;
    upgraded = true;
    return renderResolved({ url, title: attrs.get("data-title") ?? "" }, view, options);
  });
  return upgraded ? injectEmbedStyle(out) : out;
}

const DARK = ".fs-embed[data-embed=facade],.fs-embed[data-embed=card],.fs-embed[data-embed=player]";

export const EMBED_STYLE =
  `${DARK}{position:relative;box-sizing:border-box;max-width:100%;margin:1em 0;overflow:hidden;background:#111;color:#fff}` +
  ".fs-embed[data-embed=facade] .fs-embed-link,.fs-embed[data-embed=card] .fs-embed-link{position:relative;display:block;width:100%;height:100%;color:inherit;text-decoration:none}" +
  ".fs-embed[data-embed=card] .fs-embed-link{display:flex;flex-direction:column}" +
  ".fs-embed-thumb{display:block;width:100%;height:100%;object-fit:cover}" +
  ".fs-embed[data-embed=card] .fs-embed-thumb{height:auto;max-height:16em}" +
  ".fs-embed-title{display:block;padding:.75em 1em 0;font-weight:600}" +
  ".fs-embed-provider{display:block;padding:0 1em .75em;font-size:.85em;opacity:.8}" +
  ".fs-embed[data-embed=facade] .fs-embed-title,.fs-embed[data-embed=facade] .fs-embed-provider{position:absolute;left:0;right:0;z-index:1;background:rgba(0,0,0,.55)}" +
  ".fs-embed[data-embed=facade] .fs-embed-title{top:0;padding-bottom:.5em}" +
  ".fs-embed[data-embed=facade] .fs-embed-provider{bottom:0;padding-top:.5em}" +
  ".fs-embed-play{position:relative;display:block;width:100%;height:100%;padding:0;border:0;background:#111;color:#fff;cursor:pointer;font:inherit}" +
  ".fs-embed-play .fs-embed-thumb{position:absolute;inset:0}" +
  ".fs-embed-play-label{position:absolute;left:50%;top:50%;z-index:1;transform:translate(-50%,-50%);padding:.6em 1.2em;border-radius:2em;background:rgba(0,0,0,.75);font-weight:600}" +
  ".fs-embed-play:focus-visible{outline:3px solid #fff;outline-offset:-6px}" +
  ".fs-embed-frame{position:absolute;inset:0;width:100%;height:100%;border:0}" +
  ".fs-embed [hidden]{display:none!important}";

const STYLE_MARKER = "data-flagstage-embed-style";

/** Add the embed styles to a page once. */
export function injectEmbedStyle(html: string): string {
  if (html.includes(STYLE_MARKER)) return html;
  const tag = `<style ${STYLE_MARKER}>${EMBED_STYLE}</style>`;
  const head = /<\/head\s*>/i.exec(html);
  if (head) return `${html.slice(0, head.index)}${tag}\n${html.slice(head.index)}`;
  const first = html.indexOf('<div class="fs-embed"');
  return first === -1 ? html : `${html.slice(0, first)}${tag}${html.slice(first)}`;
}
