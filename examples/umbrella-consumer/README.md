# Umbrella consumer example

The same site-private importer as [`site-consumer`](../site-consumer), with one dependency: the `flagstage` umbrella package. Every import is `flagstage` or a `flagstage/<name>` subpath. No source file names `@flagstage/*`, and `script/check-consumer.mjs` fails if one does.

Use this shape when a site wants Core without choosing packages. Use `site-consumer` when it wants only some of them.
