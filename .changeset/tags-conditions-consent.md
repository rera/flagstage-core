---
"@flagstage/plugins": minor
"@flagstage/web": minor
---

Tags can run on chosen pages and hosts. Each custom tag has conditions (path, host, page type, section), a placement in the head or the start or end of the body, and an on switch, and a platform tag can have conditions too. Tags skip the editor's previews and drafts unless a site opts in, and a site can name the hosts where they run. Google Consent Mode v2 sets its defaults first in the head and updates them when the visitor chooses. A consent platform adapter API ships with OneTrust, Cookiebot, CookieYes, and IAB TCF v2 adapters. In opt-out mode the Tag Manager and Meta `noscript` fallbacks are written at the start of the body. Third-party scripts found on import become disabled custom tags for review. The Tags page edits custom tags in a form that checks each field. Settings written before this change work without a migration. `@flagstage/plugins/tags-rules` exports the custom tag field rules, and the head helper gains `insertAtHeadStart` and `insertAtBodyStart`.
