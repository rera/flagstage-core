import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildSite, detectImporter, getImporter, listImporters, type PageFetch } from "flagstage";
import { can, skillSlugFromPath } from "flagstage/core";
import { listPlugins } from "flagstage/plugins";
import { localInputToUtc } from "flagstage/publish/when";
import { WORDPRESS_IMPORTER_ID } from "flagstage/importer";

import { registerSitePlugins } from "./register.js";
import { buildLocalSite, registerConfiguredPlugins } from "./site.js";

registerSitePlugins();
assert.ok(listImporters().includes("acme-cms"), "the site importer is registered");
assert.ok(listImporters().includes(WORDPRESS_IMPORTER_ID), "built-in importers stay registered");

const acmeHome: PageFetch = async () => ({
  status: 200,
  contentType: "text/html",
  body: new TextEncoder().encode('<meta name="generator" content="Acme CMS 4">')
});

const detected = await detectImporter("https://www.acme.test/", acmeHome);
assert.equal(detected.id, "acme-cms");
const fallback = await detectImporter("https://www.acme.test/", async () => null);
assert.equal(fallback.id, "public");

const result = await getImporter(detected.id).run({
  sourceUrl: "https://www.acme.test/",
  appOrigin: "https://app.acme.test",
  siteId: "site_example",
  caps: { maxPages: 10, maxDepth: 2, maxAssets: 10 }
});
assert.equal(result.pages.length, 1);

const root = mkdtempSync(join(tmpdir(), "flagstage-umbrella-"));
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

const configured = await registerConfiguredPlugins();
assert.deepEqual(configured, ["notice"], "the plugin listed in flagstage.config.json is loaded");
assert.ok(
  listPlugins().some((plugin) => plugin.id === "notice"),
  "the site plugin is registered"
);

const pluginOut = join(root, "plugin-out");
const pluginBuild = await buildLocalSite(pluginOut, {
  siteId: "site_example",
  appOrigin: "https://app.acme.test"
});
const noticePage = readFileSync(join(pluginOut, "index.html"), "utf8");
assert.match(noticePage, /<aside class="notice" data-notice><h2>Opening hours<\/h2>/);
assert.match(noticePage, /<p class="notice-message">Open daily from 9 to 5\.<\/p>/);
assert.ok(!noticePage.includes("<!--#notice"), "the directive is expanded in the output");
assert.ok(noticePage.includes("/_flagstage/islands.js"), "the browser loader is on the page");
const moduleDir = join(pluginOut, "_flagstage", "m", "notice");
const moduleFiles = readdirSync(moduleDir);
assert.equal(moduleFiles.length, 1, "the plugin's browser module is written to the build");
assert.match(readFileSync(join(moduleDir, moduleFiles[0] ?? ""), "utf8"), /dataset\.ready/);

assert.equal(typeof can, "function");
assert.equal(typeof skillSlugFromPath, "function");
assert.equal(typeof localInputToUtc, "function");

console.log(`registered importers: ${listImporters().join(", ")}`);
console.log(`detected "${detected.id}" through the flagstage umbrella package`);
console.log(`built ${built.files} file(s) from a source directory`);
console.log(`built ${pluginBuild.files} file(s) with the site plugin "${configured.join(", ")}"`);
