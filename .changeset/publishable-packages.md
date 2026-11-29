---
"@flagstage/config": patch
"@flagstage/db": patch
"@flagstage/storage": patch
"@flagstage/core": patch
"@flagstage/ai": patch
"@flagstage/analytics": patch
"@flagstage/auth": patch
"@flagstage/sitebuild": patch
"@flagstage/domains": patch
"@flagstage/publish": patch
"@flagstage/importer": patch
"@flagstage/plugins": patch
"flagstage": patch
---

Twelve packages build to ESM with type declarations and can be installed from a registry: config, db, storage, core, ai, auth, analytics, sitebuild, domains, publish, importer, and plugins. `@flagstage/db` ships its migrations and lists `@types/pg` as a dependency because its declarations expose `pg.Pool`. The dangling `@flagstage/importer/host` export is removed. The `flagstage` umbrella package depends on all twelve at the same version and re-exports each under a subpath.
