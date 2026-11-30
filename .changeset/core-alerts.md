---
"@flagstage/plugins": minor
"@flagstage/sitebuild": minor
"@flagstage/publish": minor
"@flagstage/agent": minor
"@flagstage/core": minor
"@flagstage/db": minor
---

Breaking: remove the header and footer (`chrome`) export from core, and move site alerts into core.

Removed: `_content/chrome.json`, the `chrome` JSON Schema, the Feeds plugin's `header`, `footer`, and `alerts` settings, and the `ChromeFeed`, `FeedAlert`, and `NavItem` types with `buildChrome`, `navigationFrom`, and `footerFrom` from `@flagstage/plugins`. A site that needs the chrome export can publish it from a plugin kept outside this repository. The Feeds plugin is version 2, so a site with it on rebuilds, and its next publish removes `chrome.json` from the live tree. A saved `.flagstage/plugins.json` that still has the old settings loads without error and the keys are ignored. The type name `alerts` is now reserved beside `chrome`, `index`, and `schema`.

Alerts: migration `0012_site_alerts` adds the `site_alert` table. An alert has an id, a message, a level (`info`, `warning`, `critical`), an optional link, and an optional start and end, with the validation the Feeds setting had. Alerts are managed on the site's Schedule page and from chat. They are published to `_content/alerts.json` with `_content/schema/alerts.schema.json`, outside the snapshot, so they turn on and off with no publish. Every page now loads `_flagstage/alerts.js`, which shows the active alerts when the page is viewed. `activeAlerts` is still exported from `@flagstage/plugins`, with `alertsFile`, `alertsJsonSchema`, `parseAlert`, and the `AlertsFile` and `SiteAlert` types.

Existing `feeds.alerts` values are not migrated. Add them again on the Schedule page before the publish that removes `chrome.json`, taking the list from the `feeds` entry of `.flagstage/plugins.json`. See `docs/alerts.md` and `docs/upgrading.md`.

Admin: the site's Scheduled page is now Schedule, at `/schedule`, and `/scheduled` redirects to it. It lists scheduled publishes and alert windows together, grouped as Active, Upcoming, and Past, with an Add alert action. Editors can add, change, and end alerts. Moving or canceling a scheduled publish still needs `site.publish`.
