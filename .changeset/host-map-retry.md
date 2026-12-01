---
"@flagstage/publish": minor
"@flagstage/web": minor
"@flagstage/ui": minor
---

Retry only the host mapping. A publish that stopped at the site's address at the edge had already switched the site and copied its files, so Retry now runs a `host-map` run that writes the address again instead of repeating the whole publish. This covers go-live, publish now, an approved change, and restore.
