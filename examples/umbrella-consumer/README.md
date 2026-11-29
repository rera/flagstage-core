# Umbrella consumer example

The same site-private importer as [`site-consumer`](../site-consumer), with one dependency: the `flagstage` umbrella package. Every import is `flagstage` or a `flagstage/<name>` subpath. No source file names `@flagstage/*`, and `script/check-consumer.mjs` fails if one does.

Use this shape when a site wants Core without choosing packages. Use `site-consumer` when it wants only some of them.

It also loads a site-private plugin from the `plugins` list in `flagstage.config.json`. `plugins/notice.mjs` takes `z` and `definePlugin` from the host, so it imports nothing at run time. `src/site.ts` reads the config with `flagstage/config`, registers the plugins with `flagstage/plugins`, and builds `site/` with `flagstage/sitebuild`. `src/main.ts` checks that the page change and the browser module are in the build output. The e2e config loads the same plugin file, and `e2e/config-plugin.spec.ts` checks it on preview and on the published site.
