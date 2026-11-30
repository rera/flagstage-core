---
"@flagstage/web": patch
---

A signed-out visit to `/` goes straight to the sign-in page instead of a landing page, and the sidebar with Sign out never renders without a session. `/no-access` also sends a signed-out visit to sign-in. Sign-in, password reset, invitation links, the health check, and the public endpoints stay reachable without a session. Opening `/` while signed in now reliably goes to your landing page.
