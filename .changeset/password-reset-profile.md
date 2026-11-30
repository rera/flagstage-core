---
"@flagstage/auth": minor
"@flagstage/db": minor
"@flagstage/ui": minor
"@flagstage/web": minor
"@flagstage/cli": patch
---

Forgot password now emails a single-use reset link that expires after an hour, instead of a new password. Tokens are stored as hashes, requests are limited to three outstanding links per person, the answer is the same for unknown addresses, and a reset signs the person out everywhere. `flagstage user reset-password` no longer emails the password it prints.

The name at the bottom left of the app shell opens a menu with Profile, Security, and Sign out. The Profile page edits first and last name and manages an avatar. Its Security section changes the password (ending other sessions) and sends a reset link. The avatar is initials by default. A PNG, JPEG, GIF, or WebP up to 512 KB overrides it and is kept in the blob store; SVG is refused. Migration `0013_user_profile` adds `first_name`, `last_name`, and `avatar_key` to `user`.
