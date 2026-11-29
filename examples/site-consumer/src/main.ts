import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "@flagstage/config";
import { can, skillSlugFromPath } from "@flagstage/core";
import { detectImporter, getImporter, listImporters, type PageFetch } from "@flagstage/importer";
import { localInputToUtc } from "@flagstage/publish/when";
import { buildSite } from "@flagstage/sitebuild";

import { registerSitePlugins } from "./register.js";

registerSitePlugins();
assert.ok(listImporters().includes("acme-cms"), "the site importer is registered");
assert.ok(listImporters().includes("wordpress"), "built-in importers stay registered");

const acmeHome: PageFetch = async () => ({
  status: 200,
  contentType: "text/html",
  body: new TextEncoder().encode('<meta name="generator" content="Acme CMS 4">')
});
const unknownHome: PageFetch = async () => null;

const detected = await detectImporter("https://www.acme.test/", acmeHome);
assert.equal(detected.id, "acme-cms");
const fallback = await detectImporter("https://www.acme.test/", unknownHome);
assert.equal(fallback.id, "public");

const result = await getImporter(detected.id).run({
  sourceUrl: "https://www.acme.test/",
  appOrigin: "https://app.acme.test",
  siteId: "site_example",
  caps: { maxPages: 10, maxDepth: 2, maxAssets: 10 }
});
assert.equal(result.pages.length, 1);

const root = mkdtempSync(join(tmpdir(), "flagstage-consumer-"));
const source = join(root, "src");
mkdirSync(join(source, "_inc"), { recursive: true });
writeFileSync(join(source, "_inc", "footer.html"), "<footer>Acme</footer>\n");
writeFileSync(
  join(source, "index.html"),
  '<main>Hello</main>\n<!--#include virtual="/_inc/footer.html" -->\n'
);
const built = buildSite({ sourceDir: source, outputDir: join(root, "out") });
assert.equal(built.stitched, 1);
assert.match(readFileSync(join(root, "out", "index.html"), "utf8"), /<footer>Acme<\/footer>/);

assert.equal(typeof loadConfig, "function");
assert.equal(typeof can, "function");
assert.equal(typeof skillSlugFromPath, "function");
assert.equal(typeof localInputToUtc, "function");

console.log(`registered importers: ${listImporters().join(", ")}`);
console.log(`detected "${detected.id}" for a site with the Acme CMS generator tag`);
console.log(`built ${built.files} file(s) from a source directory`);
