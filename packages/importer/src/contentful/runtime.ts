/**
 * Scripts that carry one page's data for the site's client runtime.
 *
 * A Next.js page ships its props in `__NEXT_DATA__` (or `self.__next_f.push`
 * for the App Router) and its client bundle reads them to hydrate. A template
 * derived from one sampled page would give every imported page that page's
 * data, and the client would redraw the wrong content over the right HTML.
 * Those scripts, and the framework's own bundles, are left out. The imported
 * pages are static. Nuxt's `window.__NUXT__` is treated the same way.
 *
 * This is a content safety rule and not a claim that the rest of the page
 * works without the runtime: menus and widgets the runtime drives need the
 * plugin framework or a script of the site's own.
 */

const SCRIPT = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;

function isPageData(tag: string): boolean {
  if (/\bid=["']__NEXT_DATA__["']/i.test(tag)) return true;
  if (/self\.__next_f\b/.test(tag)) return true;
  if (/window\.__NUXT__|__NUXT_DATA__/.test(tag)) return true;
  return false;
}

function isFrameworkBundle(tag: string): boolean {
  const src = /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1] ?? "";
  return /\/_next\/static\/.+\.js(\?|$)/i.test(src) || /\/_nuxt\/.+\.js(\?|$)/i.test(src);
}

export function stripClientRuntime(html: string): { html: string; removed: number } {
  let removed = 0;
  const out = html.replace(SCRIPT, (tag) => {
    if (isPageData(tag) || isFrameworkBundle(tag)) {
      removed += 1;
      return "";
    }
    return tag;
  });
  return { html: out, removed };
}

/** Framework bundle files copied from a sampled page. They are not used once the runtime is removed. */
export function isFrameworkBundlePath(path: string): boolean {
  return /^(_next\/static\/|_nuxt\/).+\.js$/i.test(path);
}
