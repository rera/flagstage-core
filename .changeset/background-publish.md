---
"@flagstage/db": minor
"@flagstage/publish": minor
"@flagstage/importer": minor
"@flagstage/agent": minor
"@flagstage/ui": minor
"@flagstage/web": minor
---

Publish in the background. Go live, Publish now, an approved change, Apply changes, and Restore record a `publish_run` row and return at once instead of holding the request open until the live sync and CDN invalidation finish, which a load balancer idle timeout turned into a 504 on larger sites. The site overview, editor, and domain page show the running phase and update when the publish ends. A failed publish, including a host mapping failure, shows its error with Retry. A repeat of the running publish joins it and a different one is refused. Each phase logs its name, duration, and site id. The stack raises the load balancer idle timeout to 120 seconds. Run `pnpm db:migrate`, which adds the `publish_run` table.
