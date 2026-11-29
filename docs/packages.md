# Consuming Core as packages

A site repository can depend on Flagstage Core instead of forking it. Core publishes a set of `@flagstage/*` packages: ESM JavaScript with `.d.ts` files, one version for all of them. The site repository holds only what is private to that site, such as an importer for its own CMS.

Nothing is published yet. The publish workflow is in place and has never run. Until the first release, build and pack the packages from a checkout, as [Try it before a release](#try-it-before-a-release) describes.

## What is published

The published packages are the ones a plugin, a build script, or a server wrapper needs. Everything else stays private, because it is part of the shipped app and not an API.

| Package                | Use it for                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `@flagstage/importer`  | The `Importer` interface, `registerImporter`, `runImport`, and the built-in importers.        |
| `@flagstage/sitebuild` | Build a site source directory into public HTML: includes, listings, drift and publish checks. |
| `@flagstage/publish`   | Publish, roll back, schedule, and write redirects.                                            |
| `@flagstage/domains`   | Hostname checks and the CloudFront tenant adapter. Required by `publish`.                     |
| `@flagstage/storage`   | The `BlobStore` interface with filesystem and S3 stores, and request path resolution.         |
| `@flagstage/config`    | The config schema, loader, and logger.                                                        |
| `@flagstage/db`        | Drizzle schema, client, and forward-only migrations (`./schema`, `./migrate`).                |
| `@flagstage/core`      | Accounts, the access policy, platform settings, and skill files (`./skill-document`).         |
| `@flagstage/auth`      | Sign-in, sessions, and admin bootstrap on Better Auth.                                        |
| `@flagstage/ai`        | Model calls on Bedrock for import decisions and chat intent. Required by `importer`.          |

These stay private and are not on any registry:

| Package                               | Why                                                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@flagstage/agent`                    | The chat edit loop and its OpenCode subprocess. A product feature with no outside caller.      |
| `@flagstage/forms`                    | Lead forms. A product feature that the web app composes.                                       |
| `@flagstage/analytics`                | Cookie-free analytics. A product feature that the web app composes.                            |
| `@flagstage/jobs`                     | A placeholder module with no API.                                                              |
| `@flagstage/ui`                       | The design system for the web app. It needs Next.js, React, Tailwind, and the Flagstage theme. |
| `apps/web`, `apps/worker`, `apps/cli` | Shipped as container images and a bundled CLI, not as libraries.                               |

Keeping a package private costs nothing and promoting it later is not breaking. Removing a published package is. A published package may only depend on other published packages, and `node script/verify-packages.mjs` fails if it does not.

Every published package is ESM only, targets Node 22, and ships `dist/` plus `LICENSE` and `NOTICE`. `@flagstage/db` also ships `drizzle/`, the SQL migrations. Its declarations expose `pg.Pool`, so it depends on `@types/pg`.

In this repository the same packages export their TypeScript source, so `pnpm dev`, tests, and the Next.js build never wait on a package build. `publishConfig` swaps `exports`, `main`, and `types` for the `dist/` files when `pnpm pack` or `pnpm publish` runs. Use pnpm, not `npm pack`, to pack from the repository, because npm ignores those overrides.

## Install

All published packages share one version. Install the ones you import and keep them on the same version.

```bash
npm install @flagstage/importer @flagstage/sitebuild @flagstage/publish
```

Which registry serves them is a maintainer decision, described in [Publishing](#publishing). A consumer only sets the registry for the `@flagstage` scope in `.npmrc`.

```ini
# npm
@flagstage:registry=https://registry.npmjs.org

# GitHub Packages (needs a token with read:packages, even for public packages)
@flagstage:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Core is 0.x. A minor version can change an exported function. Read `CHANGELOG.md` before moving the version, and move it in a small pull request.

## Write a site-private plugin

Today the extension point is the importer registry. A plugin is a module in the site repository that exports an `Importer` and calls `registerImporter` before an import is detected or run. Core never sees the module's source.

[`examples/site-consumer`](../examples/site-consumer) is a complete site repository:

- `src/acme-importer.ts` implements `Importer` from `@flagstage/importer`.
- `src/register.ts` registers it once at process start.
- `src/main.ts` detects a site with it, runs it, and builds a small site with `@flagstage/sitebuild`.

[Write your own importer](importers.md) describes the interface, detectors, and the shape of `ImportResult`. Keep these rules for a plugin that lives outside Core:

- Import only from the published packages. A deep import such as `@flagstage/importer/dist/...` is not an API and the `exports` map blocks it.
- Register in the process that runs the import. The registry is in memory. A plugin registered in one process is not visible to another.
- Keep secrets in the environment. Do not put a token in `ImportOptions` or in the result's report. The fidelity report is stored and shown.
- Pin `@flagstage/*` to one version in the site repository. Mixing versions breaks type compatibility between packages.

What this does not do yet: the shipped web app, worker, and CLI do not load a plugin module from config. A site-private importer runs today in the site repository's own scripts and workers, which call `runImport` with a database and a store. Loading plugins into the deployed app is the job of the plugin framework, which is tracked separately. The framework is modelled on `registerImporter`, so an importer written against the shape in `@flagstage/importer` today is the closest preview of it.

## Try it before a release

```bash
pnpm install
node script/verify-packages.mjs   # builds and packs every published package into .packs/
node script/check-consumer.mjs    # installs the tarballs into a copy of examples/site-consumer
```

The second script uses plain npm in a temporary directory outside the repository. It installs the tarballs, compiles the example with `module: NodeNext`, checks that `@flagstage/*` declaration files have no type errors, imports every public entry point, and runs the example. CI runs both on every pull request, then `pnpm -r publish --dry-run`.

To use the tarballs in your own repository, install them with `file:` specs and add an `overrides` entry for each `@flagstage/*` package, as `script/check-consumer.mjs` does.

## Publishing

Maintainers publish with Changesets and the `publish-packages` workflow.

1. Every pull request that changes behavior adds a changeset with `pnpm changeset`. All packages, private ones included, move together as one fixed group.
2. Run `pnpm version-packages` and merge the result as a `Version packages` pull request.
3. Tag that commit `vX.Y.Z` and push the tag. The tag must equal the version of `@flagstage/core`.
4. The `publish-packages` workflow runs on that tag. It type-checks, runs the tests, packs, installs the example from the tarballs, and publishes. A `release` environment with required reviewers makes it wait for approval.

The workflow runs only on a `v*` tag or a manual dispatch. A dispatch defaults to a dry run, and a real publish from a dispatch needs the run to start on a `v*` tag. Nothing runs on a push to a branch or on a pull request.

Choose the registry with the `PACKAGE_REGISTRY` repository variable, `npm` or `github`, or with the `registry` input on a dispatch. The default is `npm`.

| Registry | Needs                                                                                |
| -------- | ------------------------------------------------------------------------------------ |
| `npm`    | An npm organization named `flagstage`, and an `NPM_TOKEN` repository secret.         |
| `github` | The repository owned by a `flagstage` GitHub organization. `GITHUB_TOKEN` is enough. |

Recommendation: npm.

- Core is Apache-2.0 and public. Anyone can install it without a token. GitHub Packages requires a token with `read:packages` for every install, public packages included, in every developer shell and CI job.
- GitHub Packages only serves a scope that equals the repository owner. The packages are `@flagstage/*` and the repository is owned by `rera`, so the GitHub option is blocked until the repository moves to a `flagstage` organization. The workflow stops with that message.
- npm publishes with provenance from the workflow, so a consumer can tie a version to the commit that built it.
- A private site repository can still use a private mirror. Point `@flagstage:registry` at it in `.npmrc`.

Choose GitHub Packages only if the packages must stay private to one GitHub organization, and move the repository to an organization named `flagstage` first.
