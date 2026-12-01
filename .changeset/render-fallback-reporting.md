---
"@flagstage/importer": minor
---

The import report and the fidelity report count every page that was read without running its scripts because the browser could not render it, per page with the reason and in total. The browser context is replaced every 100 pages and after a page fails to render, so long crawls stay stable. While a page renders, the requests it makes to its own origin for data are listed in the import report, each path once with the number of pages that made it. Nothing is captured or rewritten.
