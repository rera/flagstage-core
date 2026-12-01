---
"@flagstage/plugins": minor
"@flagstage/importer": minor
---

Importing a site makes fewer and better tags. A snippet that differs from page to page only by the page's own address, such as a comments widget, becomes one tag that reads the address in the browser and runs only on the pages it came from. An inline snippet is a third-party tag only when the address it assigns to the created script's `src` is third-party, so a snippet that merely mentions another address stays in the page. A shared `og:image` becomes the page default for good: the SEO setting `preferDefaultImage` makes `defaultImage` win over a page's first content image, and the import turns it on. Third-party scripts that load in place and run before consent are listed in the fidelity report as `sync-script` rows. The loader reads every `flagstage:scope` meta tag and combines them, so a second plugin's list no longer switches off the first's modules.
