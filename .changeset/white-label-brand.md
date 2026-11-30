---
"@flagstage/web": minor
"@flagstage/config": minor
"@flagstage/core": minor
"@flagstage/db": minor
"@flagstage/ui": minor
"@flagstage/cli": minor
---

Add white-label branding. A platform admin sets a product name, logo, favicon, and optional primary and accent colors, and can hide the name beside the logo, in Admin settings. The sign-in page, shell, page title, share card, manifest, icons, chat avatar, and email read it, then the deployment config's `brand` block, then the Flagstage defaults. `brand.favicon`, `brand.hideWordmark`, `brand.primaryColor`, and `brand.accentColor` join the config file.
