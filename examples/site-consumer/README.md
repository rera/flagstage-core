# Site consumer example

A site repository that depends on Flagstage Core as packages and ships a site-private importer. Nothing here is forked from Core. See [Consuming Core as packages](../../docs/packages.md).

- `src/acme-importer.ts` is the external plugin. It implements `Importer` from `@flagstage/importer`.
- `src/register.ts` registers it at process start.
- `src/main.ts` detects a site with it, runs it, and builds a small site with `@flagstage/sitebuild`.

CI runs `node script/check-consumer.mjs` from the Core repository root. It packs every published package, installs the tarballs into a copy of this directory with npm, type-checks it against the built `.d.ts` files with `module: NodeNext`, and runs it.
