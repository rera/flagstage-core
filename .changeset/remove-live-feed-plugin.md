---
"@flagstage/plugins": minor
---

Breaking: remove the built-in Live feed plugin (`live`). Its `LIVE_PLUGIN_ID`, `livePlugin`, and `feedFiles` exports are gone, and a site that used it no longer gets `posts.json` feeds, older-post segments, or the browser poller for `data-flagstage-live` sections. A `live` entry left in a site's `.flagstage/plugins.json` is ignored on load and stays in the file. Sites that need a live feed should move to a site-private plugin.
