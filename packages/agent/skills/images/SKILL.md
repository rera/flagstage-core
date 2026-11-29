---
name: images
description: "Use when placing or replacing images."
---

# Images

Use files already in the snapshot. Do not hotlink. Do not upscale a small photo into a full-width hero. Keep any credit the file already shows.

Write a plain `<img src alt>`. Publish adds sizes, AVIF and WebP copies, `width`, `height`, and lazy loading, so do not write `srcset`, `<picture>`, or `loading` by hand. Add `data-flagstage-image="off"` to an image that must stay exactly as written.
