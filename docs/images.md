# Images

Image handling is part of Core. Every site gets it, whether it was imported, written in chat, or built by hand. There is nothing to turn on.

## What every site gets

- **Sizes.** An `<img>` of a stored JPEG, PNG, or WebP gets a `srcset` and `sizes`. Publish makes one copy for each breakpoint narrower than the image, and the image itself is offered at its own width. A copy is never enlarged.
- **Modern formats.** The same sizes are made as AVIF and WebP, and the page offers them in a `<picture>`. The original format stays as the fallback, so a browser that knows neither still gets a working image.
- **Dimensions.** `width` and `height` are set on every image whose size is known, so the page does not shift as images load. If a page sets only one, the other follows the shape of the image.
- **Loading.** Images in the header and navigation load right away, and so do the first images in the body. Every other image gets `loading="lazy"` and `decoding="async"`. Footer images are always lazy. A tracking pixel is not counted as the first image.
- **Caching.** Sized copies are written under `assets/img/` with the hash of the original in the name. That path is served with `Cache-Control: public, max-age=31536000, immutable`, so a changed image is a new file and never a stale one.

```html
<!-- What you write -->
<img src="/photos/dock.jpg" alt="The dock" />

<!-- What the published page has -->
<picture>
  <source
    type="image/avif"
    srcset="
      /assets/img/f42b136e2f184996-480-q75.avif   480w,
      /assets/img/f42b136e2f184996-960-q75.avif   960w,
      /assets/img/f42b136e2f184996-1000-q75.avif 1000w
    "
    sizes="(min-width: 960px) 960px, 100vw"
  />
  <source
    type="image/webp"
    srcset="
      /assets/img/f42b136e2f184996-480-q75.webp   480w,
      /assets/img/f42b136e2f184996-960-q75.webp   960w,
      /assets/img/f42b136e2f184996-1000-q75.webp 1000w
    "
    sizes="(min-width: 960px) 960px, 100vw"
  />
  <img
    src="/photos/dock.jpg"
    alt="The dock"
    width="1000"
    height="600"
    srcset="
      /assets/img/f42b136e2f184996-480-q75.jpg  480w,
      /assets/img/f42b136e2f184996-960-q75.jpg  960w,
      /photos/dock.jpg                         1000w
    "
    sizes="(min-width: 960px) 960px, 100vw"
    loading="lazy"
    decoding="async"
  />
</picture>
```

Markup you write is never changed, only added to. Alt text, classes, captions, and any attribute already on the `<img>` stay as written.

## Existing responsive markup

A page that already has `srcset`, `sizes`, or a `<picture>` keeps all of it.

- An `<img srcset>` whose files are all stored in the site stays as it is, and gains AVIF and WebP `<source>` elements ahead of it, one per candidate, with the same descriptors and the same `sizes`. If one candidate is not a stored file, the image is left alone, because a partial list could pick a different picture.
- A `<picture>` keeps its `<source>` elements in order. Each stored JPEG or PNG source gets modern counterparts immediately before it, with the same `media` and `sizes`, so art direction still works. A source that already has an AVIF or WebP source before it with the same `media` is not given another. A picture with no modern source at all gets one for its fallback `<img>`.
- An image on another host stays as it is, apart from loading.

## Settings

Every site has these defaults. To change them, use the Images page of the site's plugins, or the `images` entry in `.flagstage/plugins.json`:

```json
{
  "version": 1,
  "plugins": {
    "images": { "settings": { "widths": [400, 800, 1600], "quality": 70, "formats": ["webp"] } }
  }
}
```

| Setting       | Default                           | Meaning                                                                                                                                            |
| ------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `widths`      | `[480, 960, 1440]`                | Breakpoints in pixels. An image gets one size for each that is narrower than it, and its own width.                                                |
| `quality`     | `75`                              | Quality of the copies, from 1 to 100. AVIF is encoded 20 lower, which looks the same at a smaller size. It is part of the file's name.             |
| `formats`     | `["avif", "webp"]`                | Modern formats to make, best first. Use `[]` to make only sizes in the original format.                                                            |
| `sizes`       | `(min-width: 960px) 960px, 100vw` | The `sizes` attribute for a generated `srcset`. An image that sets `width="300"` gets `(max-width: 300px) 100vw, 300px` instead.                   |
| `eager`       | `1`                               | How many images in the body of each page load right away.                                                                                          |
| `rehostHosts` | `[]`                              | Hosts an import copies every file from, such as a file CDN. An import already copies the images, fonts, video, and audio pages load from any host. |
| `skipHosts`   | `[]`                              | Hosts an import never copies from. Their media stays on the host.                                                                                  |
| `providers`   | `[]`                              | Image hosts that resize from a URL parameter, as `{ host, param }`. Their images get a `srcset` and are not copied.                                |
| `resizer`     | empty                             | An address with `{src}` and `{width}`. When set, stored images use that service and publish makes no copies of its own.                            |

Set `"enabled": false` on the `images` entry to turn the whole pipeline off for a site. Pages are no longer rewritten. Sized copies that a page already names, such as those an import wrote into the source, are still published, so no image breaks.

To leave one image exactly as written, add `data-flagstage-image="off"` to the `<img>` or the `<picture>`. It still counts as one of the body images, so the image after it is lazy. An image with `data-src`, `data-srcset`, `data-lazy-src`, or `data-original`, which a lazy-loading script fills in, is left alone the same way. An animated image gets dimensions and loading but no copies, because a copy would keep only the first frame.

Wrapping an `<img>` in a `<picture>` changes the DOM, so a style rule such as `.card > img` no longer matches. Write `.card img`, or opt the image out.

## How it works

Three pieces share one set of rules, in `@flagstage/plugins` (`optimizeImages`):

1. **The import** rewrites each page's HTML as an import step (see below). It names the sized files from the asset map and writes the optimized markup into the site's source, so imported pages are editable as they will be served. It does no pixel work.
2. **Publish** runs the same rewrite over every page it builds, so a page written in chat, or an image added later, gets the same treatment. It then makes the files the pages name.
3. **The asset map**, `.flagstage/assets.json`, lists the old address, hash, content type, and dimensions of each stored image. Publish also reads the size of an image the map does not list.

A sized copy is named `assets/img/{hash}-{width}-q{quality}.{ext}`, where `{hash}` is the first 16 hex digits of the sha256 of the original's bytes. The name says everything needed to make the file, so a page never needs a separate list of what to generate, and:

- **Images are stored once.** The same bytes at two paths, or on a thousand pages, are one set of files.
- **A publish makes only what is new.** A file named by a page is looked up in the previous snapshot by name. A text edit makes no files. A new image makes only its own.
- **A publish reads everything again** when `.flagstage/plugins.json` or `.flagstage/assets.json` changes, or when a stored JPEG, PNG, or WebP is replaced or removed. Otherwise it rebuilds the pages the edit reaches, as for any incremental publish.
- **Memory follows the number of distinct files.** Pages are processed a few at a time and are not kept. Sharp reads each original once for all of its sizes.
- **A file that cannot be made is never named.** If an image cannot be decoded, the page keeps its original `<img>`. Markup an import wrote that names such a file is trimmed back to the original.

Publish needs [Sharp](https://sharp.pixelplumbing.com/), which is an optional dependency of `@flagstage/publish`. Without it a site still gets dimensions and lazy loading, and no `<picture>` or `srcset`. The container image installs it.

## Adding an import rewrite step

The import runs its HTML rewrites as an ordered list of steps in `packages/importer/src/html-steps.ts`. Images is the first. A step is a function of one page:

```ts
import type { HtmlStep } from "./html-steps";

export const exampleStep: HtmlStep = {
  id: "example",
  rewrite(html, page, context) {
    // page.path is "news/index.html" and page.url is "/news/".
    // context has the source address, the asset map, and the site's plugin config.
    return html;
  }
};
```

Add it to `IMPORT_HTML_STEPS`. Steps run in order, each on the output of the one before. They run after shared blocks such as the header, footer, and sidebar are pulled out into `_inc/`, so each fragment there is rewritten once as a file of its own, and a page has an `<!--#include -->` where the block was. A step can then write markup that depends on the page, such as lazy loading, without stopping a block from being shared. A step adds to the markup and never removes what the page said. It reads one page at a time and writes no file, so a site of any size is rewritten in constant memory. Running a step on its own output must change nothing, because publish runs the same rules over the same pages later.

## Known limits

- CSS `background-image` and `<img>` inside `<noscript>`, `<template>`, scripts, and comments are left alone.
- A sized copy that no page names any more stays in the output until the next publish that reads every page.
- The editor has no image upload yet. An image added to the source gets sizes when publish can find it in the snapshot.
