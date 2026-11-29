---
"@flagstage/plugins": minor
"@flagstage/sitebuild": minor
"@flagstage/importer": minor
"@flagstage/publish": minor
"@flagstage/agent": minor
"@flagstage/core": minor
"@flagstage/db": minor
"@flagstage/config": minor
"@flagstage/web": minor
---

Add the plugin framework. `registerPlugin` takes typed settings and hooks for index, generate, transform, edge rules, browser modules with consent, routes, editor tools and skills, an admin page, and import discovery. The Plugins page is built from the registry, with per-site enable and a settings form drawn from each schema. Plugin secrets are stored encrypted per site. Imports ask every plugin's `discover` function about the pages they found, so one step serves every import source. A consuming site lists its own plugin modules in `flagstage.config.json`. Forms moves onto the framework.
