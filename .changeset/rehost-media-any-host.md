---
"@flagstage/importer": minor
"@flagstage/plugins": minor
---

An import now copies the images, fonts, video, and audio that pages load from any host into the site, so an imported copy has no hotlinked media. It reads `img`, `picture`, `video`, and `audio` sources, `srcset` and the `data-src`, `data-srcset`, and `data-original` attributes, a video's poster, share images and icons in the head, and `url()` in styles and stylesheets, and never a plain link. A file is kept only when the server's Content-Type says it is media, so an address with no extension, such as a signed image link, works and gets the right extension. Media is downloaded as each page is captured, while its address is still good. Limits are the asset cap, 32 MB for an image or font, 64 MB for video and audio, and 256 MB in total. The Images plugin has a new `skipHosts` setting for hosts that must keep their media, and `rehostHosts` still copies every file from the hosts it names.
