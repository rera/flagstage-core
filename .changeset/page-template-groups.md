---
"@flagstage/importer": minor
---

Contentful templates work for the page groups a site is made of: articles and hubs, section pages and a home page, events and series pages, and long landings. A page's sections keep the site's own markup, because each section type gets a template derived from the rows of the sampled pages. A list's rows are chosen by shape, links and JSON-LD images read the entry, and a block is dropped when its field or list is empty. Sub-navigation, FAQ, timeline, tabs, card grids, and forms render without a sample, and a form posts to the site's form endpoint. The template language gains `else`, `unless`, `as`, `limit`, `loop`, and an `href` filter. The fidelity report names placeholders a page has no value for.
