---
"@flagstage/web": minor
"@flagstage/worker": patch
---

New site can import a Contentful space. The form takes the space ID, environment, access token, locale, and a sample limit, lists the space's content types so each can be included, given its own limit and URL pattern, or changed to a block or data, and runs a dry run before the import. The token is sealed when stored and removed once the import starts.
