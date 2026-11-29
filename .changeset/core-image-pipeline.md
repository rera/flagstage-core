---
"@flagstage/plugins": minor
"@flagstage/publish": minor
"@flagstage/importer": minor
---

Image handling is now part of Core and runs for every site, with no plugin to turn on. Publish gives each `<img>` of a stored JPEG, PNG, or WebP a `srcset` and `sizes` over the site's breakpoints, AVIF and WebP copies in a `<picture>` with the original as the fallback, `width` and `height`, and `loading="lazy"` with `decoding="async"` below the fold, leaving header and navigation images and the first body image eager. Existing `srcset` and `<picture>` markup is kept, and its stored sources gain modern counterparts. The copies are named `assets/img/{hash}-{width}-q{quality}.{ext}` from the original's content hash, so the same bytes are stored once, a publish makes only the files it has not made before, and the path is served with a one year immutable cache. The importer's HTML rewrite now runs as an ordered list of steps (`IMPORT_HTML_STEPS`), and the image step rewrites plain `<img>` tags in imported pages. The Images plugin keeps its id and settings and gains `quality` and `formats`; `enabled: false` turns the pipeline off, and `data-flagstage-image="off"` leaves one image alone. `@flagstage/publish` adds Sharp as an optional dependency; without it a site still gets dimensions and lazy loading.
