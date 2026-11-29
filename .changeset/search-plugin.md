---
"@flagstage/plugins": minor
"@flagstage/publish": minor
"@flagstage/storage": minor
"@flagstage/importer": minor
---

Add the Search plugin. Native search builds an index of the published pages and shows a search box on any site. Algolia is the first hosted provider: app ID, index, record mapping, and a search-only key are per-site settings in the Plugins page, and the admin key is an encrypted per-site secret that only the server reads. On go live, only the records of changed, removed, or unpublished pages are sent, with a dry-run mode that logs them. Plugins get a new `publish` hook that runs after a snapshot goes live, with the site's secrets and a state the plugin keeps. The importer leaves a same-site search form for the Search plugin instead of removing it.
