# flagstage

One install for Flagstage Core. It depends on every published `@flagstage/*` package at the same version and re-exports each one under a subpath.

```bash
npm install flagstage
```

```ts
import { registerImporter, type Importer } from "flagstage";
import { buildSite } from "flagstage/sitebuild";
import { localInputToUtc } from "flagstage/publish/when";
```

The root entry is the common API: importers, `buildSite`, storage, and config. Every other package is a subpath: `flagstage/ai`, `analytics`, `auth`, `config`, `core`, `db`, `domains`, `importer`, `plugins`, `publish`, `sitebuild`, and `storage`, plus `flagstage/core/skill-document`, `flagstage/plugins/tags-rules`, `flagstage/db/schema`, `flagstage/db/migrate`, `flagstage/publish/when`, and `flagstage/auth/password-policy`.

Install the `@flagstage/*` packages directly instead when you want only some of them. See [Consuming Core as packages](https://github.com/rera/flagstage-core/blob/main/docs/packages.md).
