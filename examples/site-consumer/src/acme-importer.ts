import type { ImportOptions, ImportResult, Importer, PageFetch } from "@flagstage/importer";

export const ACME_IMPORTER_ID = "acme-cms";

const GENERATOR = /<meta[^>]+name=["']generator["'][^>]+content=["']Acme CMS/i;

/**
 * A site-private importer. It lives in the site repository, not in Flagstage Core.
 * Core only sees the `Importer` shape: an id, a label, a detector, and a run.
 */
export const acmeImporter: Importer = {
  id: ACME_IMPORTER_ID,
  label: "Acme CMS",

  async detect(url: string, fetchPage: PageFetch) {
    const home = await fetchPage(url);
    if (!home || home.status !== 200) return null;
    const html = new TextDecoder().decode(home.body);
    if (!GENERATOR.test(html)) return null;
    return { match: true, confidence: 0.9, evidence: "Acme CMS generator tag on the home page." };
  },

  async run(options: ImportOptions): Promise<ImportResult> {
    const body = new TextEncoder().encode(
      `<!doctype html><title>Imported from ${options.sourceUrl}</title>\n`
    );
    return {
      pages: [{ path: "index.html", body, contentType: "text/html; charset=utf-8" }],
      assets: [],
      redirects: [],
      forms: [],
      report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
      stats: { pages: 1, assets: 0 }
    };
  }
};
