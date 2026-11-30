import { SeoSettingsError, enhanceHtml, seoSettingsFrom } from "@flagstage/plugins";

import type { HtmlStep } from "./html-steps";

/**
 * Completes the metadata an imported page left out: its title, a description
 * taken from its first paragraph, and the matching Open Graph tags. They land
 * in the page, where a person or the editor can read and change them.
 *
 * A shared head file is read through, so the page is given only what neither
 * it nor the file has. What the page already has is kept as it is: its title, description,
 * canonical link, robots tag, and structured data from the source site. The
 * step adds nothing that depends on the site's address, such as canonical
 * links, absolute image URLs, or structured data, because the address can
 * change after the import. A publish adds those from the settings.
 */
export const seoStep: HtmlStep = {
  id: "seo",
  rewrite(html, page, context) {
    let settings;
    try {
      settings = seoSettingsFrom(context.pluginsText);
    } catch (error) {
      if (error instanceof SeoSettingsError) return html;
      throw error;
    }
    if (!settings) return html;
    return enhanceHtml(html, page.path, settings, "import", context.readInclude);
  }
};
