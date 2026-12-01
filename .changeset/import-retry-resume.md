---
"@flagstage/importer": patch
"@flagstage/web": patch
---

Retry continues from the pages and files the failed import captured, and clears captures that a retry replaced. An import that stops in-process can be retried and deleted, and a replaced run never runs beside its replacement. Import progress is written to the database at most every few seconds, and the crawl records progress in small segments instead of rewriting one growing file.
