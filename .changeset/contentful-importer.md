---
"@flagstage/importer": minor
"@flagstage/cli": minor
---

A Contentful importer reads a space through the Content Delivery API and writes its pages, a template for each page type derived from sampled public pages, and the files those pages use. Settings include a sample limit per content type, a URL pattern per type, and a locale. The access token is a sealed per-run secret that is removed from the import row when the run ends. Re-imports into the same site read only changes through the Sync API. `flagstage contentful dry-run` reports what an import would do per type.
