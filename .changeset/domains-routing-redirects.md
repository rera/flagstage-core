---
"@flagstage/core": minor
"@flagstage/plugins": minor
"@flagstage/publish": minor
"@flagstage/web": minor
---

Make Domains the one admin page for how traffic reaches a site, with DNS, Routing, and Redirects tabs. Routing lists origin routes with a pending and applied state and an Apply changes bar. Redirects move out of the plugin list into their own tab, and the saved rules stay where they were. The `domain.manage` permission is renamed `site.domains` and gates every tab. On CloudFront, one trailing `*` in a redirect and `keepQuery` now work, and a redirect the function cannot apply is refused when you save. A `*` can no longer fill in the host of an absolute target. Redeploy the stack's viewer-request function before publishing a wildcard or `keepQuery` redirect.
