---
"@flagstage/config": minor
"@flagstage/core": minor
"@flagstage/importer": minor
"@flagstage/cli": minor
"@flagstage/worker": minor
"@flagstage/web": minor
---

Render pages in headless Chromium during an import, so content a script adds is imported. This is the default; `IMPORT_RENDER=http` or `flagstage import --render http` reads only the HTML the server sends. Every request the browser makes passes the public-address check. `IMPORT_RENDER_CONCURRENCY` and `IMPORT_RENDER_TIMEOUT_MS` tune it, and the image now carries Chromium.

Raise or lower the page and asset caps for one run with `--max-pages` and `--max-assets`, or with `IMPORT_MAX_PAGES` and `IMPORT_MAX_ASSETS`. A flag wins over the variable, and the variable wins over the Admin setting. Values outside the platform bounds are refused.
