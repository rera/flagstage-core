---
"@flagstage/plugins": minor
"@flagstage/importer": minor
---

The Contentful importer hands its pages to plugin discovery. Each page carries the entry it came from, and the video, form, and list-of-links markers it leaves are claimed by the Embeds, Forms, and Pagination plugins through the new `findAreas` helper. An import writes `.flagstage/plugins.json` and `.flagstage/discovery.json`, and the fidelity report lists the markers no plugin took.
