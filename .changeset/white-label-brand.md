---
"@flagstage/web": minor
"@flagstage/config": minor
"@flagstage/core": minor
"@flagstage/db": minor
"@flagstage/ui": minor
"@flagstage/cli": minor
---

Add white-label branding. A platform admin sets a product name, logo, and favicon, and can hide the name beside the logo, in Admin settings. The sign-in page, shell, page title, chat avatar, and email read it, then the deployment config's `brand` block, then the Flagstage defaults. `brand.favicon` and `brand.hideWordmark` join the config file.
