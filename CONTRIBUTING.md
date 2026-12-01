# Contributing to Flagstage Core

Thanks for looking. Flagstage Core is the self-hosted edition: an organization runs many accounts, each account runs sites, and people change those sites in chat.

[GAPS.md](docs/GAPS.md) is what is still rough in v1, and it links the deferred GitHub issues. Do not copy an issue back into that file as a second list.

## Development setup

Requirements: Node.js 22, pnpm 10, and Docker (for Postgres and the evaluation stack). `flagstage.config.json` in the repo root is the product config.

```bash
cp .env.example .env
docker compose up -d postgres
pnpm install
pnpm db:migrate
pnpm dev
```

Open http://localhost:3000. The first admin comes from `adminEmail` in `flagstage.config.json`. The web log prints a one-time sign-in link. A first run has no accounts and no sites. `pnpm dev:sites` serves a published site from local files. It is a development script, not an app route.

`docker compose up` from a clean checkout starts Postgres and the web app. The image pins OpenCode 2.2.7. A checkout that is not the image needs that `opencode` binary on `PATH` for local chat. The model is Amazon Bedrock, called with the task role.

## Repo tour

| Path                   | What it is                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `apps/web`             | Next.js UI, API, auth, and auth-gated previews                                          |
| `apps/worker`          | One-off import process and the chat Lambda handler                                      |
| `apps/cli`             | `flagstage` admin CLI                                                                   |
| `packages/config`      | `flagstage.config.json` and the environment schema. Docs are generated from the schema. |
| `packages/db`          | Drizzle schema and migrations                                                           |
| `packages/auth`        | Better Auth email and password                                                          |
| `packages/core`        | Accounts, memberships, `can()`                                                          |
| `packages/storage`     | `BlobStore` (`fs` and `s3`)                                                             |
| `packages/importer`    | Importer registry, detectors, the public crawler, and the WordPress importer.           |
| `packages/agent`       | OpenCode subprocess runner and skills                                                   |
| `packages/ai`          | Intent, trust judge, and reply calls                                                    |
| `packages/sitebuild`   | SSI include stitch, listing pages, and a content-hash manifest for publish              |
| `packages/publish`     | Stitch a snapshot, publish the diff, and roll back                                      |
| `packages/domains`     | DNS checklist and CloudFront tenants                                                    |
| `packages/plugins`     | Plugin registry, build hooks, import discovery, routes, and the Forms plugin            |
| `packages/forms`       | Lead forms                                                                              |
| `packages/analytics`   | Beacon, collect, rollups                                                                |
| `packages/ui`          | Shared primitives and the English message catalog                                       |
| `infra/cloudformation` | CloudFormation stack. `./deploy.sh` is not run from CI.                                 |
| `docs/`                | Self-hosting and operator docs                                                          |

## Conventions

- TypeScript strict. Route handlers and server actions, not a second RPC framework.
- One place for each task. Delete unused code. Do not add feature flags.
- Authorization goes through `can()` in `packages/core`.
- The product word is Account. Do not introduce a Customer entity.
- Sign-in is email and password. Do not add an identity-provider client in `src/`.
- Chat is the only way to request a change. Do not add inbound email, SMS, or Slack.
- UI strings live in `packages/ui/src/messages/en.json`. v1 is English only.
- Customer websites keep their own voice. Do not apply Flagstage's marketing voice to imported sites.

## Tests

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Unit tests do not call AWS. Adapters take a mocked client. Integration tests that need Postgres use PGlite or the compose database when `DATABASE_URL` is set. A test that needs two real connections, such as the lock order of a publish and a site delete, runs only when `TEST_DATABASE_URL` points at a server where the role may create databases. The test makes and drops its own database, and CI does not set the variable.

## CI

Pull requests and pushes to `main` run lint, typecheck, unit tests, and browser tests. The workflow uses no secrets and does not call AWS.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm e2e
```

`pnpm format:check` is not in that workflow. It currently fails on `main`.

`pnpm e2e` is the browser suite. With Docker, and with `DATABASE_URL` unset, it starts Postgres on port 54329. Point `DATABASE_URL` at a Postgres you already have to skip that. The suite uses Chromium. The suite runs the web app in development mode, hides Next's development overlay, and stops the app and its helper servers when the runner exits, including when the runner is killed.

## Names in the repository

Use made-up names and reserved domains such as example.com, never real companies, customers, or organizations, in code, tests, fixtures, docs, comments, commit messages, and PR text. [AGENTS.md](AGENTS.md) has the full rule and what may be named.

## Developer Certificate of Origin

This project uses a Developer Certificate of Origin sign-off instead of a contributor license agreement. Apache-2.0 inbound contributions stay under Apache-2.0.

Certify your commit:

```bash
git commit -s -m "Describe the change"
```

That adds:

```text
Signed-off-by: Your Name <you@example.com>
```

By signing off, you certify the statement in [Developer Certificate of Origin 1.1](https://developercertificate.org/).

## Changesets

User-visible changes need a changeset so the fixed version group stays in lockstep:

```bash
pnpm exec changeset
```

## Pull requests

Use the pull request template. Fill in the DCO checkbox. Keep the change focused.

Questions go to [SUPPORT.md](SUPPORT.md). How the project is maintained is [GOVERNANCE.md](GOVERNANCE.md).

## Good first issues

See `docs/contributing/starter-issues.md`.
