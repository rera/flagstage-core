import { convertEmbedIframes, embedSettingsFrom } from "@flagstage/plugins";

import type { HtmlStep } from "./html-steps";

/**
 * An iframe from a service core can embed becomes the embed directive, so the
 * imported page is embedded through core: publish looks the address up with
 * oEmbed, saves a thumbnail, and writes a play button in place of a frame
 * that would load the service's player and cookies on every visit.
 *
 * It converts only for a site whose Embeds plugin is on, and only for
 * services the site's settings allow. Any other iframe, such as a map, is left
 * as it was. The step does no network work: it rewrites one page's markup.
 *
 * Steps run after shared blocks move into `_inc/`, and each fragment is a page
 * of its own, so an iframe in a shared footer is converted once in the
 * fragment and the pages that include it are untouched. The directive for an
 * iframe depends only on the iframe, so a block stays identical on every page.
 */
export const embedStep: HtmlStep = {
  id: "embeds",
  rewrite(html, _page, context) {
    if (!/<iframe\b/i.test(html)) return html;
    const settings = embedSettingsFrom(context.pluginsText);
    return settings ? convertEmbedIframes(html, settings) : html;
  }
};
