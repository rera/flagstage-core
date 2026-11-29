import { performance } from "node:perf_hooks";

import { relatedPages, type PageFacts } from "../packages/plugins/src/index";

const PAGE_COUNT = 20_000;
const MAX_MILLISECONDS = 30_000;

const pages = Array.from({ length: PAGE_COUNT }, (_, index): PageFacts => ({
  id: String(index),
  type: "article",
  path: `stories/${String(index).padStart(5, "0")}.html`,
  url: `/stories/${index}.html`,
  title: `Story ${index}`,
  description: "",
  date: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
  author: "",
  section: "News",
  tags: ["common"],
  taxonomy: { category: ["News"], tags: ["common"] },
  refs: [],
  image: "",
  imageAlt: "",
  imageWidth: 0,
  imageHeight: 0,
  fields: {}
}));
const index = { pages };
const settings = { mode: "taxonomy" as const, taxonomies: [], sameType: true };

const started = performance.now();
let results = 0;
for (const page of pages) {
  results += relatedPages({ page, index, args: {} }, settings).length;
}
const milliseconds = performance.now() - started;

console.log(
  JSON.stringify({
    pages: PAGE_COUNT,
    results,
    milliseconds: Math.round(milliseconds)
  })
);

if (milliseconds >= MAX_MILLISECONDS) {
  throw new Error(
    `Related-content evaluation took ${Math.round(milliseconds)} ms; expected less than ${MAX_MILLISECONDS} ms.`
  );
}
