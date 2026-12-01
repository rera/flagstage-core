---
"@flagstage/importer": patch
"@flagstage/plugins": minor
"@flagstage/sitebuild": minor
---

Import far larger sites in the same memory. A site of 20,000 pages of 18 KB with 10,000 images of 12 KB now imports in the default 4 GB task, where the import used to run out of memory at about 8,000 pages. Shared blocks are grouped by a hash instead of by their text, pages are decoded one at a time, each stage's result is let go once the next exists, and the build no longer keeps every page alive through the facts it records. `discoverPlugins` also returns the edits behind `replaced`, `applyPageEdits` applies them, and `@flagstage/sitebuild` can write a baseline from its pages one at a time.
