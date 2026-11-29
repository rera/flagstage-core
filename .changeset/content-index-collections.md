---
"@flagstage/plugins": minor
"@flagstage/sitebuild": minor
---

Add the content index and collection blocks. Every public page gets an index record (id, type, author, taxonomy, references, image with alt and size) that plugins and templates read. Pages can show named collections with field-aware templates (`{{#if image}}`, `{{author}}`), and the incremental build replaces only the records of pages that changed. Add the Related content, Curated collections, and Taxonomy archives plugins, each with discovery and import hints, and a `collections` plugin hook.

This expands the required `PageFacts` shape. Plugins that construct `PageFacts` records must add the new identity, author, taxonomy, reference, and image metadata fields when upgrading.
