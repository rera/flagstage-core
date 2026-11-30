---
"@flagstage/web": patch
"@flagstage/config": patch
"@flagstage/publish": patch
---

Show a site's default address on the production domain instead of `.localhost`, and link it when it is a real domain. Admin pages, publishing, redirects, and cross-origin checks now share one rule for that address.
