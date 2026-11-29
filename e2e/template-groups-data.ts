import { writeFileSync } from "node:fs";

import {
  FIXTURE_SITE,
  TEMPLATE_GROUPS,
  groupHarness
} from "../packages/importer/src/contentful/fixtures";

/**
 * Imports the template group fixtures and writes, for each sampled page, the HTML the stand-in
 * public site serves and the HTML the import produced. `template-groups.spec.ts` compares them
 * in a browser. Nothing here reaches Contentful or the internet.
 */

const outPath = process.argv[2];
if (!outPath) throw new Error("Usage: template-groups-data.ts <output file>");

const decoder = new TextDecoder();
const harness = groupHarness();
const result = await harness.run();
const files = new Map([...result.pages, ...result.assets].map((file) => [file.path, file.body]));

const groups = [];
for (const group of TEMPLATE_GROUPS) {
  const pages = [];
  for (const sample of group.samples) {
    const source = await harness.site.fetchPage(`${FIXTURE_SITE}${sample}`);
    const imported = files.get(sample === "/" ? "index.html" : `${sample.slice(1)}/index.html`);
    if (!source || !imported) throw new Error(`No sampled page or import for ${sample}`);
    pages.push({
      path: sample,
      source: decoder.decode(source.body),
      imported: decoder.decode(imported)
    });
  }
  groups.push({ id: group.id, title: group.title, pages });
}

writeFileSync(outPath, JSON.stringify({ groups }));
