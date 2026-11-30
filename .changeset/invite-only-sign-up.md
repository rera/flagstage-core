---
"@flagstage/auth": minor
"@flagstage/web": minor
"@flagstage/ui": minor
---

Make account creation invite-only. The public email sign-up endpoint now refuses every request, so an address cannot be registered ahead of the person an invitation was written for. A new invitee sets their password on the invitation page, which creates the account for the invited address only, accepts the invitation, and signs them in. Sign-in, password reset, and the first-admin bootstrap are unchanged.
