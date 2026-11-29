---
"@flagstage/importer": minor
"@flagstage/plugins": minor
---

Every import now runs one asset step. Files on the hosts a site names are copied into the site under `assets/hosted/`, every reference to them is rewritten across pages, templates, includes, feeds, and stylesheets, and `.flagstage/assets.json` records old address to site path with each image's size. Remote files are limited to 32 MB, and active content is not copied onto the site's origin. A re-import reads the previous snapshot and does not download unchanged files. The new Images plugin adds `srcset` and `sizes` (from a provider's width parameter or a resizer), `width` and `height`, and lazy loading below the fold, and its `discover` hands imported `<img>` markup from the public crawl, WordPress, and Contentful to it.
