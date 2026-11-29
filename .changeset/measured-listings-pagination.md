---
"@flagstage/plugins": minor
"@flagstage/importer": minor
"@flagstage/sitebuild": minor
"@flagstage/publish": minor
---

Move measured listings onto the Pagination plugin. An import with list pages now writes Pagination settings, with fresh numbering for newest-first lists, stable numbering for oldest-first lists, and `?page=` or `?offset=` addresses kept, instead of `.flagstage/listings.json`. A crawled address the plugin does not serve is a 301 to the same page. Discovery adds section and tag lists only where the pages have sections and tags. An incremental build now runs plugin hooks, so editing one item changes only its list pages.

`@flagstage/importer` no longer exports `LISTINGS_PATH`, because an import no longer writes that file. Code that read it can use the literal `.flagstage/listings.json`, which the older listing engine in `@flagstage/sitebuild` still reads.
