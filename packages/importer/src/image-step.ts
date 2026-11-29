import {
  ImageSettingsError,
  imageSettingsFrom,
  optimizeImages,
  type ImageInfo
} from "@flagstage/plugins";

import type { HtmlStep } from "./html-steps";

/**
 * Plain `<img>` tags become the optimized markup a site gets by default:
 * dimensions, a `srcset` and `sizes`, AVIF and WebP in a `<picture>`, and
 * lazy loading below the fold. Existing `srcset` and `<picture>` markup is
 * kept and its stored sources gain modern counterparts.
 *
 * The step only names files. A publish makes the sized copies from the names,
 * so an import does no pixel work and a re-import costs nothing extra.
 */
export const imageStep: HtmlStep = {
  id: "images",
  rewrite(html, page, context) {
    if (!/<img\b/i.test(html)) return html;
    let settings;
    try {
      settings = imageSettingsFrom(context.pluginsText);
    } catch (error) {
      if (error instanceof ImageSettingsError) return html;
      throw error;
    }
    if (!settings) return html;
    return optimizeImages(html, {
      settings,
      pageUrl: page.url,
      assets: context.assets,
      variants: context.canMakeVariants,
      lookup: (path): ImageInfo | undefined => {
        const file = context.assets.files[path];
        return file
          ? {
              sha256: file.sha256,
              width: file.width,
              height: file.height,
              contentType: file.contentType
            }
          : undefined;
      }
    });
  }
};
