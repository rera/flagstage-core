---
"@flagstage/plugins": patch
"@flagstage/sitebuild": patch
"@flagstage/importer": patch
"@flagstage/agent": patch
---

Find the real end of a page's `<head>` with one shared, parser-aware helper instead of a first-match `</head>` pattern. A `</head>` inside a comment, script, style, attribute value, or template no longer takes injected tags, which fixes the islands loader, the alerts script, embed styles, pagination head tags, page SEO tags and defaults, the importer's shared-meta mapping, and the editor's retag. A head with no closing tag ends where the body starts. A page with no head gets the loaders at the end of its body or page, pagination tags in a new head (unless an include comes first, which may supply the head), and its embed styles before the first embed. Setting a page's SEO still refuses a page with no head. The sitemap now lists a page whose canonical is `http://` on the same host as an `https://` site.
