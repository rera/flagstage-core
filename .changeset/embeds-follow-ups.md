---
"@flagstage/core": patch
"@flagstage/plugins": patch
"@flagstage/publish": patch
---

Embeds: finish links left by the lookup limit or a failed lookup on a later publish without an edit to their pages, count thumbnails against the limit and stop downloading them every build, cut a large page from an unlisted service instead of failing, use the oEmbed title over an iframe's generic one, convert SoundCloud share dialog players, and make discovery follow the `providers` list as the import step does.
