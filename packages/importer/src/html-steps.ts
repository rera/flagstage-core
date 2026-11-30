import { PLUGINS_PATH, isHtmlPath, publicUrl, type AssetMap } from "@flagstage/plugins";

import { embedStep } from "./embed-step";
import { imageStep } from "./image-step";
import { seoStep } from "./seo-step";
import type { CapturedFile, ImportResult } from "./types";

/** What a step can see of the import it runs in. */
export type HtmlStepContext = {
  /** The address the site was imported from. */
  sourceUrl: string;
  /** Old address to site path, and what is known about each stored file. */
  assets: AssetMap;
  /** Text of the `.flagstage/plugins.json` this import wrote. Settings a step needs are read from it. */
  pluginsText: string | null;
  /** Whether this process can make sized copies of images. */
  canMakeVariants: boolean;
  /** The text of a shared file by its include address, such as `/_inc/site-head.html`. Null when the import has none. */
  readInclude(virtual: string): string | null;
};

export type HtmlStepPage = {
  /** Source path, such as `news/index.html`. */
  path: string;
  /** Public address, such as `/news/`. */
  url: string;
};

/**
 * One rewrite of an imported page's HTML: image optimization, embeds, and
 * SEO metadata, which runs last so it sees the finished page. Others are
 * added to {@link IMPORT_HTML_STEPS}.
 *
 * A step is a pure function of one page and the context: it reads no other
 * page and writes no file, so a site of any size is rewritten one page at a
 * time. It adds to the markup and never removes what the page said. Running
 * a step on its own output must change nothing, because later edits and a
 * publish run the same code over the same pages.
 *
 * Steps run after shared blocks are pulled out into `_inc/`. A block is
 * shared only when it is byte for byte the same on most pages, and a step
 * can write different markup into the same block on different pages, such
 * as lazy loading that depends on how many images come before it. Each
 * `_inc/` fragment is run as a page of its own, and a page sees an include
 * directive where the block was. A step that needs to know what is in a
 * shared block reads it with `context.readInclude`.
 */
export type HtmlStep = {
  id: string;
  rewrite(html: string, page: HtmlStepPage, context: HtmlStepContext): string;
};

/** Steps in the order they run. Each sees the output of the one before. */
export const IMPORT_HTML_STEPS: readonly HtmlStep[] = [imageStep, embedStep, seoStep];

function isStepPage(file: CapturedFile): boolean {
  return isHtmlPath(file.path) && !file.path.startsWith(".flagstage/");
}

/** Run `steps` over every HTML page of an import. Other files pass through untouched. */
export function runHtmlSteps(
  result: ImportResult,
  context: Omit<HtmlStepContext, "pluginsText" | "readInclude">,
  steps: readonly HtmlStep[]
): ImportResult {
  if (steps.length === 0) return result;
  const plugins = result.pages.find((file) => file.path === PLUGINS_PATH);
  const decoder = new TextDecoder();
  const includes = new Map<string, Uint8Array>();
  for (const file of result.pages) {
    if (file.path.startsWith("_inc/")) includes.set(`/${file.path}`, file.body);
  }
  const full: HtmlStepContext = {
    ...context,
    pluginsText: plugins ? decoder.decode(plugins.body) : null,
    readInclude: (virtual) => {
      const body = includes.get(virtual);
      return body ? decoder.decode(body) : null;
    }
  };
  const encoder = new TextEncoder();
  const pages = result.pages.map((file) => {
    if (!isStepPage(file)) return file;
    const before = decoder.decode(file.body);
    let html = before;
    const page = { path: file.path, url: publicUrl(file.path) };
    for (const step of steps) html = step.rewrite(html, page, full);
    return html === before ? file : { ...file, body: encoder.encode(html) };
  });
  return { ...result, pages };
}
