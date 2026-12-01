---
"@flagstage/core": minor
"@flagstage/importer": minor
---

Public fetches connect to the addresses they checked, so a name that resolves to a public address for the check and a private one for the connection gets nothing. They also give up on a server that does not connect within 10 seconds, answer within 300, or keep sending within 300. The private-address list now covers `::a.b.c.d`, `64:ff9b::/96`, and `2002::/16`. A fetch can take a size limit by content type and an abort signal: media downloads refuse an image or font over 32 MB from the response headers, before the body is read, and are cancelled when the asset step returns or the import fails. Rehosting also copies `image-set()` entries, and the icons in feeds and web app manifests, and points a link to an already copied image at the copy. A crawl that resumes scans the pages and stylesheets it had already captured. A remote SVG, or a font served as `application/octet-stream`, keeps its address and is no longer listed as a missing asset.
