---
"@flagstage/plugins": minor
"@flagstage/storage": patch
---

Add the Feeds plugin. It publishes `_content/chrome.json` (navigation and footer from the site's includes, plus time-windowed alerts from the plugin's settings) and a JSON feed for each page and a paged list for each content type under `_content/`, with JSON Schemas for every format. The files are versioned, and the live host serves `_content/` with a short public cache.
