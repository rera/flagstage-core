# Consuming Core as packages

A site repository can depend on Flagstage Core instead of forking it. Core publishes twelve `@flagstage/*` packages and one umbrella package, `flagstage`: ESM JavaScript with `.d.ts` files, one version for all of them. The site repository holds only what is private to that site, such as an importer for its own CMS.

Nothing is published yet. The publish workflow is in place and has never run. Until the first release, build and pack the packages from a checkout, as [Try it before a release](#try-it-before-a-release) describes.

## What is published

The published packages are the ones a plugin, a build script, or a server wrapper needs. Everything else stays private, because it is part of the shipped app and not an API.

| Package                | Use it for                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `@flagstage/importer`  | The `Importer` interface, `registerImporter`, `runImport`, and the built-in importers.                        |
| `@flagstage/sitebuild` | Build a site source directory into public HTML: includes, listings, drift and publish checks.                 |
| `@flagstage/publish`   | Publish, roll back, schedule, and write redirects.                                                            |
| `@flagstage/plugins`   | The plugin registry, import discovery, build hooks, routes, and the built-in plugins. Required by `importer`. |
| `@flagstage/domains`   | Hostname checks and the CloudFront tenant adapter. Required by `publish`.                                     |
| `@flagstage/storage`   | The `BlobStore` interface with filesystem and S3 stores, and request path resolution.                         |
| `@flagstage/config`    | The config schema, loader, and logger.                                                                        |
| `@flagstage/db`        | Drizzle schema, client, and forward-only migrations (`./schema`, `./migrate`).                                |
| `@flagstage/core`      | Accounts, the access policy, platform settings, and skill files (`./skill-document`).                         |
| `@flagstage/auth`      | Sign-in, sessions, and admin bootstrap on Better Auth.                                                        |
| `@flagstage/ai`        | Model calls on Bedrock for import decisions and chat intent. Required by `importer`.                          |
| `@flagstage/analytics` | The cookie-free beacon, visit rollups, and stored daily counts. Required by `importer`.                       |
| `flagstage`            | The umbrella: depends on all twelve at one version and re-exports each under a subpath.                       |

These stay private and are not on any registry:

| Package                               | Why                                                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@flagstage/agent`                    | The chat edit loop and its OpenCode subprocess. A product feature with no outside caller.      |
| `@flagstage/forms`                    | Lead forms. A product feature that the web app composes.                                       |
| `@flagstage/jobs`                     | A placeholder module with no API.                                                              |
| `@flagstage/ui`                       | The design system for the web app. It needs Next.js, React, Tailwind, and the Flagstage theme. |
| `apps/web`, `apps/worker`, `apps/cli` | Shipped as container images and a bundled CLI, not as libraries.                               |

Keeping a package private costs nothing and promoting it later is not breaking. Removing a published package is. A published package may only depend on other published packages, and `node script/verify-packages.mjs` fails if it does not.

Every published package is ESM only, targets Node 22, and ships `dist/` plus `LICENSE` and `NOTICE`. `@flagstage/db` also ships `drizzle/`, the SQL migrations. Its declarations expose `pg.Pool`, so it depends on `@types/pg`.

In this repository the same packages export their TypeScript source, so `pnpm dev`, tests, and the Next.js build never wait on a package build. `publishConfig` swaps `exports`, `main`, and `types` for the `dist/` files when `pnpm pack` or `pnpm publish` runs. Use pnpm, not `npm pack`, to pack from the repository, because npm ignores those overrides.

## Install

All published packages share one version. There are two ways to install them. Both resolve to the same code, so pick on convenience.

### Separate packages

Install the `@flagstage/*` packages you import.

```bash
npm install @flagstage/importer @flagstage/sitebuild @flagstage/publish
```

```ts
import { registerImporter } from "@flagstage/importer";
import { buildSite } from "@flagstage/sitebuild";
```

Choose this when a repository uses a few packages and wants its dependency list to say which. A package pulls in only what it needs. `@flagstage/sitebuild` has no `@flagstage` dependency, while `@flagstage/importer` brings in `ai`, `analytics`, `config`, `core`, `db`, `plugins`, `publish`, `sitebuild`, and `storage`.

### The umbrella package

Install `flagstage`. It depends on all twelve packages at its own version, so one line installs the whole set.

```bash
npm install flagstage
```

```ts
import { registerImporter, buildSite, type Importer } from "flagstage";
import { can } from "flagstage/core";
import { localInputToUtc } from "flagstage/publish/when";
```

The root entry is the common API for site code: `registerImporter`, `getImporter`, `listImporters`, `detectImporter`, `runImport`, the importer types, `buildSite`, the blob stores, and `loadConfig`. Every package is also a subpath, named without the scope: `flagstage/ai`, `analytics`, `auth`, `config`, `core`, `db`, `domains`, `importer`, `plugins`, `publish`, `sitebuild`, and `storage`. A package's own subpaths follow it: `flagstage/core/skill-document`, `flagstage/plugins/tags-rules`, `flagstage/db/schema`, `flagstage/db/migrate`, `flagstage/publish/when`, and `flagstage/auth/password-policy`.

Choose this when a site wants Core without selecting packages, or wants one version to bump. The umbrella adds no code of its own. Each subpath re-exports the matching `@flagstage/*` package, so there is one copy of each package in `node_modules` and one importer registry. Do not install `flagstage` and a different version of a `@flagstage/*` package side by side. Mixing is safe only when the versions are equal.

`script/verify-packages.mjs` fails when the umbrella lacks a dependency or a subpath for any published package, so a new package or entry point cannot ship without it.

Unlike the root entry, a subpath loads only the package it names. The root entry loads `importer`, `sitebuild`, `storage`, and `config`, and through them most of the rest, including the AWS SDK clients. A script that needs one small piece should import the subpath.

### Registry

Core publishes to public npm. Nothing needs a token to install, and the default `.npmrc` is enough. A private mirror works the same way: point the scope at it.

```ini
@flagstage:registry=https://registry.npmjs.org
```

The unscoped `flagstage` package always comes from the default registry, so set `registry=` instead if the mirror must serve it too.

Core is 0.x. A minor version can change an exported function. Read `CHANGELOG.md` before moving the version, and move it in a small pull request.

## Write a site-private plugin

Today the extension point is the importer registry. A plugin is a module in the site repository that exports an `Importer` and calls `registerImporter` before an import is detected or run. Core never sees the module's source.

Two complete site repositories show it, one for each install:

- [`examples/site-consumer`](../examples/site-consumer) depends on separate `@flagstage/*` packages.
- [`examples/umbrella-consumer`](../examples/umbrella-consumer) depends only on `flagstage`, and no source file names `@flagstage/*`.

Each has `src/acme-importer.ts`, which implements `Importer`, `src/register.ts`, which registers it once at process start, and `src/main.ts`, which detects a site with it, runs it, and builds a small site.

`examples/umbrella-consumer` also loads a site-private plugin from the `plugins` list in its `flagstage.config.json`, through `flagstage/config` and `flagstage/plugins`, and builds a small site with it (`plugins/notice.mjs`, `src/site.ts`). The e2e suite loads the same plugin file and checks it on preview and on the published site. See [Write a plugin](plugins.md#site-private-plugins-in-a-consuming-site-repo).

[Write your own importer](importers.md) describes the interface, detectors, and the shape of `ImportResult`. Keep these rules for a plugin that lives outside Core:

- Import only from the published packages. A deep import such as `@flagstage/importer/dist/...` is not an API and the `exports` map blocks it.
- Register in the process that runs the import. The registry is in memory. A plugin registered in one process is not visible to another.
- Keep secrets in the environment. Do not put a token in `ImportOptions` or in the result's report. The fidelity report is stored and shown.
- Pin `@flagstage/*` and `flagstage` to one version in the site repository. Mixing versions breaks type compatibility between packages.

Plugins are the larger extension point. [Write a plugin](plugins.md) describes `@flagstage/plugins`, and the deployed app loads the modules listed under `plugins` in `flagstage.config.json`. The importer registry above stays for a site that only adds an importer and runs `runImport` from its own scripts and workers.

## Try it before a release

```bash
pnpm install
node script/verify-packages.mjs   # builds and packs every published package into .packs/
node script/check-consumer.mjs    # installs the tarballs into copies of every example
```

The second script runs each example with plain npm in a temporary directory outside the repository. It installs the tarballs, compiles the example with `module: NodeNext`, checks that Flagstage declaration files have no type errors, imports every public entry point, and runs the example. For an umbrella-only example it also fails if the example depends on a `@flagstage/*` package or names one in its source. CI runs both on every pull request, then `pnpm -r publish --dry-run`.

To use the tarballs in your own repository, install them with `file:` specs and add an `overrides` entry for each `@flagstage/*` package and for `flagstage`, as `script/check-consumer.mjs` does.

## Publishing

Maintainers publish with Changesets and the `publish-packages` workflow.

1. Every pull request that changes behavior adds a changeset with `pnpm changeset`. All packages, private ones and the umbrella included, move together as one fixed group.
2. Run `pnpm version-packages` and merge the result as a `Version packages` pull request.
3. Tag that commit `vX.Y.Z` and push the tag. The tag must equal the version of `@flagstage/core`, and `flagstage` has the same version. Tag the merged commit on `main`. The workflow refuses a tag on a commit that is not on `main`, such as the pull request's own commit after a squash merge.
4. The `publish-packages` workflow runs on that tag. A `build` job type-checks, runs the tests, packs, installs every example from the tarballs, and uploads the thirteen tarballs. A `publish` job waits for a reviewer to approve the `release` environment, then runs `npm publish` on exactly those tarballs.

The workflow runs only on a `v*` tag or a manual dispatch. A dispatch defaults to a dry run, which publishes nothing and needs no approval, and a real publish from a dispatch needs the run to start on a `v*` tag. Nothing runs on a push to a branch or on a pull request.

The registry is public npm, and the workflow publishes nowhere else.

### How the workflow authenticates

The primary path is npm trusted publishing. The `publish` job has `id-token: write`. `npm publish` (npm 11.5.1 or newer, which the job installs) exchanges the run's GitHub identity for a short-lived credential tied to this repository, workflow file, and environment, and records provenance. No long-lived token is involved, and there is no `NPM_TOKEN` to leak.

The `publish` job downloads the tarballs the `build` job made and does not check out the repository. It runs no repository script while it holds the OIDC permission.

The fallback is a token, for the first publish only. npm can configure a trusted publisher only on a package that already exists, so the first publish of each package cannot use OIDC. Token mode is off unless a run asks for it: the `token-fallback` input on a dispatch, or the repository variable `NPM_TOKEN_FALLBACK=true` for a tag run. In token mode the job needs the `NPM_TOKEN` secret and fails if it is empty. It writes no token to disk.

The workflow publishes with `--provenance`. `flagstage` goes last because it depends on the others, except on its first release, when it goes first: it is the only unscoped name, so it is the only one npm can refuse or someone else can hold, and a refusal then stops the run before any `@flagstage/*` package is out.

Before it publishes anything, the workflow checks what it can. In token mode it runs `npm whoami` and stops if the token does not authenticate. In OIDC mode it stops if any package it would publish is not on npm yet, because trusted publishing cannot create a package. It also looks up every version on npm. A version that is already there is skipped only when its `dist.integrity` equals the SHA-512 of the tarball the `build` job made. A different tarball under the same name and version fails the run with nothing published, because it means someone else published that version. That check also makes it safe to re-run a release that stopped partway. Use "Re-run failed jobs", within the artifact's seven-day retention, so the `publish` job gets the same tarballs. Do not use "Re-run all jobs": `pnpm pack` does not write byte-identical tarballs (the order of rewritten `workspace:` dependencies varies), so the versions already on npm would no longer match and the run would stop.

Names to know before the first publish:

- The `flagstage` npm organization exists and owns the `@flagstage` scope.
- The unscoped name `flagstage`. `npm view flagstage` returns 404, so it looks free, but npm can still reject a name that is too close to an existing one, and anyone can claim it before the first release. The first release publishes it before anything else, so either case stops that run with nothing published. Then publish the umbrella as `@flagstage/all`. Rename `packages/flagstage` to `packages/all` with that name, set `UMBRELLA` in `script/lib/workspace.mjs`, change the `flagstage` name in the `Publish` step of `publish-packages.yml`, update the fixed group in `.changeset/config.json`, and change the `flagstage/...` imports in the docs and the umbrella example.

### Release security checklist

Do these once, in this order, before the first release. Each one is a setting on npm or GitHub that the repository cannot enforce from a file.

> **Neither the `release` environment nor the `v*` tag ruleset exists yet.** A repository owner has to create both by hand. GitHub creates an environment with no reviewer the first time a workflow names it and runs that job without approval, so the `publish` job reads the environment first and fails, with nothing published, unless it has at least one required reviewer. That is the only one of these settings the workflow checks. Nothing checks the tag ruleset: without it, anyone with write access can push a `v*` tag and start a release that only the reviewer stands in front of.

Accounts:

- [ ] Every maintainer account on npm and GitHub has two-factor authentication on, with a security key or authenticator app.
- [ ] The `flagstage` npm organization requires two-factor authentication for all members.
- [ ] The organization has one owner today. Add a second owner so a lost account does not lock the scope, and keep the member list to people who release.

GitHub environment and tags:

- [ ] Create the environment `release` (Settings, Environments). Add a required reviewer, turn on "Prevent self-review", and limit deployment to tags matching `v*`. With "Prevent self-review" on, whoever pushes the tag cannot approve the run, so the environment needs a second reviewer.
- [ ] Add a tag ruleset (Settings, Rules, Rulesets) for `v*` that restricts creation, update, and deletion to maintainers, and blocks force pushes. A tag decides what gets published, so only people who may release can create one.
- [ ] Keep the secrets in the `release` environment, not at repository level, so only an approved `publish` job can read them.

Forks and pull requests:

- [ ] The workflow has no `pull_request` trigger, so a fork cannot start it. A fork that pushes a tag runs the workflow in the fork, with the fork's own empty secrets and no access to this repository's npm trust.
- [ ] Under Settings, Actions, General: require approval for workflow runs from outside collaborators, and leave "Send write tokens to workflows from pull requests" and "Send secrets and variables to workflows from pull requests" off.
- [ ] Trusted publishing is bound to `rera/flagstage-core`, the file `publish-packages.yml`, and the environment `release`. A copy of the workflow in a fork does not match, and npm refuses its credential.

First publish, with a short-lived token:

1. [ ] On npm, create a granular access token. Under "Packages and scopes", give it read and write on **All packages**. A token limited to the `@flagstage` scope cannot create the unscoped `flagstage`, and the "Organizations" permission grants no publish rights at all. Neither works for the first release. "All packages" can write every package your npm account can, so give it the shortest expiry npm allows, create it for this one run, and revoke it right after (step 5). If npm offers to let the token bypass two-factor authentication, allow it, because the workflow cannot answer a one-time password prompt. If the run fails before publishing because the token does not authenticate, nothing is on npm yet: fix the token and run again.
2. [ ] Add it as the `NPM_TOKEN` secret of the `release` environment.
3. [ ] Run the workflow on the `v*` tag in token mode: set the repository variable `NPM_TOKEN_FALLBACK` to `true` before pushing the tag, or dispatch on the tag with `dry-run` off and `token-fallback` on. Approve the `release` environment. Check the provenance badge on each package page.
4. [ ] For each of the thirteen packages, open its npm settings, add a trusted publisher of type GitHub Actions, and enter owner `rera`, repository `flagstage-core`, workflow `publish-packages.yml`, and environment `release`. The thirteen are `@flagstage/ai`, `analytics`, `auth`, `config`, `core`, `db`, `domains`, `importer`, `plugins`, `publish`, `sitebuild`, `storage`, and `flagstage`.
5. [ ] Revoke the token on npm, delete the `NPM_TOKEN` secret, and delete the `NPM_TOKEN_FALLBACK` variable.
6. [ ] On each package, set publishing access to require two-factor authentication and disallow tokens. After that, only a trusted publisher or a person with 2FA can publish.

Later releases use OIDC only. A new package added to the fixed group needs steps 1 to 6 again for that package alone. An OIDC run that includes a package npm does not have yet stops before it publishes anything.

Why npm:

- Core is Apache-2.0 and public. Anyone can install it without a token. GitHub Packages requires a token with `read:packages` for every install, public packages included, in every developer shell and CI job.
- GitHub Packages only serves a scope that equals the repository owner, and has no unscoped packages. The repository is owned by `rera`, so neither `@flagstage/*` nor `flagstage` can publish there.
- npm trusted publishing and provenance let a consumer tie a version to the commit that built it, with no stored publish token.
- A private site repository can still use a private mirror. Point `@flagstage:registry` at it in `.npmrc`.
