---
"@flagstage/importer": minor
"@flagstage/plugins": minor
"@flagstage/publish": minor
"@flagstage/web": minor
---

Add the Origin routes plugin and compile plugin edge rules into the CloudFront stack. A site keeps selected paths, such as `/app/*`, on an existing app origin, and the origin's response comes back unchanged. Publish writes a site's `/_flagstage/edge.json` rules into the key value store, so redirects, rewrites, and Pagination's `?offset=` addresses work on a deployed host. `pnpm dev:sites` proxies origin routes. The stack gains four `OriginRoutePath` parameters, set with `ORIGIN_ROUTE_PATHS` in `deploy.sh`; only those behaviors switch origin. Publish checks edge rule limits before a site goes live, and `approveImport` takes a `beforeLive` hook for it.
