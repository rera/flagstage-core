<!-- copy-review: required before announce -->

# Flagstage Core

Import the site you already have. Change it in chat. Publish when the preview looks right.

Flagstage Core is self-hosted software for a team that runs many accounts and many sites. Someone on the team edits a site in chat, looks at a preview, and publishes. Live sites are static files. Visitors never hit the app.

![The site page, with the import live and ready for a chat edit](docs/assets/screenshot-app.png)

## Quickstart

1. Edit `flagstage.config.json`. Set the domain, the organization name, the first admin email, the Bedrock model id, the region, and the SES from-address. Logo and brand live in that file too.
2. Use a release, or fork and customize. No public image is released yet, and the template has no default `ImageUri` or `LambdaImageUri`. Set `CFN_TEMPLATE_BUCKET` to an existing private S3 bucket in the stack region. From a checkout, `./deploy.sh --build` builds both images and pushes them to your own ECR, then deploys. To deploy images you already pushed, set `IMAGE_URI` and `LAMBDA_IMAGE_URI`. A deploy without images stops with a message. See [Deploy on AWS](docs/self-hosting/aws.md), which also says which region to deploy in.
3. Delegate the domain to the name servers the script prints.

The app is `https://{domain}`. A published site is `https://{slug}.{domain}`, served from S3 through CloudFront. The web log prints a one-time sign-in link for `adminEmail`. A first run has no accounts and no sites.

Publish can also be scheduled. In the builder, Schedule pins the current draft and a time in the site's time zone, with an optional revert time. Chat accepts the same request in plain words. On AWS, EventBridge Scheduler fires the publish. Locally, the web process checks every few seconds. See [What happens when](docs/design/what-happens-when.md).

To work on a checkout instead:

```bash
cp .env.example .env
docker compose up -d postgres
pnpm install
pnpm db:migrate
pnpm dev
```

Open http://localhost:3000 and sign in with the one-time link from the web log. `pnpm dev:sites` serves published files at `http://127.0.0.1:8088` for local viewing. That process is not an app route.

## Roles

| Who            | Sidebar                                                                  | Can do                                            |
| -------------- | ------------------------------------------------------------------------ | ------------------------------------------------- |
| Account member | All sites, People, and Skills above the selected site                    | Read sites, people, and skills                    |
| Account admin  | The same, with New site on All sites                                     | Import, invite, and publish inside those accounts |
| Org admin      | Account links plus Usage, the account switcher, and platform admin pages | Manage every account and the install settings     |

Account links stay above the selected site. Use All sites to switch sites. One site in the account opens on that site's overview. The desktop sidebar collapses to an icon rail. Addresses look like `/a/harbor/sites`. Opening another account's address shows no access.

## Architecture

```mermaid
flowchart LR
  staff[Staff] --> alb[Load balancer]
  alb --> web[Web]
  web --> pg[(Postgres)]
  web --> chatFn[Chat Lambda]
  web --> importTask[Import task]
  chatFn --> files[Snapshot storage]
  importTask --> files
  visitors[Visitors] --> edge[CloudFront]
  edge --> files
```

The web process is one always-on Next.js container: the UI, auth, previews, forms, and the analytics collect endpoint. Chat runs OpenCode in one Lambda. Imports run as one-off tasks. Postgres holds the transcript and the draft lock. There is no Redis and no always-on worker.

OpenCode calls Amazon Bedrock with the task role. The subprocess does not receive the database URL or static access keys.

Product settings are `flagstage.config.json`. Secrets stay in the environment locally and in encrypted SSM Parameter Store parameters on AWS.

## Plugins

A plugin adds one capability to a site. Core ships Forms, Pagination (numbered, previous and next, load more, infinite scroll), Embeds (oEmbed, resolved at publish, with a click-to-load facade), Tags (marketing and tracking tags that wait for consent), and Search (a built-in index, or Algolia configured per site). A site-private plugin can be anything else, such as a proxy to a partner API. It has an id, a typed settings schema, and hooks: `index`, `generate`, `transform`, `edge`, `client`, `publish`, routes, editor tools and skills, an admin page, and discovery. A site turns each plugin on in its Plugins page, and sets it up in a form drawn from the schema. A key that must stay on the server is stored encrypted for that site and never sent to a browser.

Plugins also decide what an import hands them. Each plugin carries a `discover` function, and an import runs every plugin's against the pages it found. A WordPress site, a public crawl, and a Contentful import all go through the same step, and a plugin registered later finds its content on a re-import. A consuming site lists its own plugin modules in `flagstage.config.json` under `plugins`. See [Write a plugin](docs/plugins.md).

## Docs

- [Documentation index](docs/index.md)
- [Getting started](docs/getting-started.md)
- [Deploy on AWS](docs/self-hosting/aws.md)
- [Write a plugin](docs/plugins.md)
- [Write your own importer](docs/importers.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Upgrading](docs/upgrading.md)

## Using Flagstage Core as a dependency

A downstream repository can deploy its own stack from a pinned Core release. Pin one semver tag. Upgrade in a small pull request that moves the pin to the next tag, builds from that tag, and runs the downstream checks. Roll back by reverting that pull request. If the new version has already migrated the database, restore a backup before starting the previous image. See [Upgrading](docs/upgrading.md).

The apps (`apps/web`, `apps/worker`, `apps/cli`) are not libraries. They reach the world as container images, so a downstream deploys Core by pinning a tag, as this section describes. A pnpm git dependency on one workspace path, such as `github:rera/flagstage-core#vX.Y.Z&path:apps/web`, does not install. Pin the repository with a submodule at a tag.

To write code against Core, such as a site-private importer or a build script, depend on the published packages instead. See [Consume Core as packages](#consume-core-as-packages).

```bash
git submodule add https://github.com/rera/flagstage-core.git core
git -C core fetch origin tag vX.Y.Z
git -C core checkout vX.Y.Z
git add core
```

Replace `vX.Y.Z` with the tag. The parent repository records that commit. To upgrade, fetch the new tag, check it out, and commit the submodule pointer again.

Keep `flagstage.config.json` in the downstream repository. Do not commit it into the submodule. The simplest way to use it is a thin image `FROM` the Core image, with the config, `brand/`, and plugins copied in and `FLAGSTAGE_CONFIG` set, so Core is not rebuilt. See [Consumer images](docs/consumer-images.md). Building Core again from a copy of the submodule with the downstream config copied over the root file, as below, also works.

```bash
rm -rf /tmp/flagstage-build
cp -a core /tmp/flagstage-build
cp deploy/flagstage.config.json /tmp/flagstage-build/flagstage.config.json
docker build -f /tmp/flagstage-build/docker/Dockerfile \
  -t registry.example.com/flagstage-core:vX.Y.Z \
  /tmp/flagstage-build
docker build -f /tmp/flagstage-build/docker/Dockerfile --target lambda \
  -t registry.example.com/flagstage-core:vX.Y.Z-lambda \
  /tmp/flagstage-build
```

`deploy/flagstage.config.json`:

```json
{
  "domain": "sites.example.com",
  "orgName": "Example Organization",
  "adminEmail": "admin@example.com",
  "bedrockModelId": "amazon.nova-micro-v1:0",
  "region": "us-east-1",
  "sesFrom": "noreply@sites.example.com",
  "brand": {
    "name": "Example",
    "color": "#1f4d3a"
  }
}
```

Add `"plugins": ["./plugins/events.mjs"]` to that file to register plugins that belong to the site. Paths are relative to the config file, and the modules have to be in the image too. See [Write a plugin](docs/plugins.md#site-private-plugins-in-a-consuming-site-repo).

`brand.logo`, `brand.favicon`, and `brand.hideWordmark` are optional. The two paths are relative to the config file, and those files have to be in the build directory too. A platform admin can override all of it in the app. See [Branding](docs/branding.md). The app reads this file at startup. `FLAGSTAGE_CONFIG` can point at another path.

Pass stack parameters from the downstream repository. The template to deploy is the one in the pin, `core/infra/cloudformation/template.yaml`. `Domain`, `BedrockModelId`, and `SesFrom` should match the config file. `ImageUri` and `LambdaImageUri` are the images built from the same tag. Deploy in us-east-1 so CloudFront can use the certificate.

```bash
aws cloudformation deploy \
  --region us-east-1 \
  --stack-name flagstage \
  --template-file core/infra/cloudformation/template.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    Domain=sites.example.com \
    BedrockModelId=amazon.nova-micro-v1:0 \
    SesFrom=noreply@sites.example.com \
    ImageUri=registry.example.com/flagstage-core:vX.Y.Z \
    LambdaImageUri=registry.example.com/flagstage-core:vX.Y.Z-lambda \
    Name=flagstage
```

`Name` is a short prefix for resource names. `AlarmEmail` is optional. Leave the importer model parameters at their defaults unless the stored importer setting uses another model. `DbDeletionProtection` defaults to `true`. Set it to `false` only for a stack you intend to delete. Deleting the stack snapshots Postgres and keeps the sites bucket.

## Consume Core as packages

A site repository can depend on Core instead of forking it. Twelve `@flagstage/*` packages build to ESM with type declarations, all on one version: `importer`, `sitebuild`, `publish`, `domains`, `storage`, `config`, `db`, `core`, `auth`, `ai`, `analytics`, and `plugins`. The `flagstage` umbrella package depends on all twelve and re-exports them under subpaths. They are published to public npm. The chat editor, forms, the UI kit, and the three apps stay private. The full list and the reason for each is in [docs/packages.md](docs/packages.md).

Install only the packages you use, or everything through the umbrella:

```bash
npm install @flagstage/importer @flagstage/sitebuild @flagstage/publish
npm install flagstage   # then: import { registerImporter } from "flagstage"; import { can } from "flagstage/core"
```

Nothing is published yet. To try the packages from a checkout, build and pack them, then install the tarballs into the example site:

```bash
pnpm install
node script/verify-packages.mjs   # build and pack into .packs/
node script/check-consumer.mjs    # install into examples/site-consumer and examples/umbrella-consumer, type-check, run
```

### Write a site-private plugin

A plugin that belongs to one site lives in that site's repository. Today the extension point is the importer registry. Export an `Importer` and register it before an import is detected or run:

```ts
import { registerImporter, type Importer } from "@flagstage/importer";

const acme: Importer = {
  id: "acme-cms",
  label: "Acme CMS",
  detect: async (url, fetchPage) => {
    /* return { match, confidence, evidence } or null */
    return null;
  },
  run: async (options) => {
    /* return an ImportResult */
    throw new Error("not implemented");
  }
};

registerImporter(acme);
```

[`examples/site-consumer`](examples/site-consumer) and [`examples/umbrella-consumer`](examples/umbrella-consumer) are working versions, one per install style, that CI installs from tarballs. [Write your own importer](docs/importers.md) describes the interface. The shipped web app and worker do not load a plugin module from config yet, so a site-private importer runs in the site repository's own process until the plugin framework lands. [docs/packages.md](docs/packages.md) covers what a plugin may import and how maintainers publish.

## Releases

There are no git tags yet. A version is an annotated semver tag on `main`, named `vX.Y.Z`, for example `v0.1.0`. That tag is what a downstream pins. Twelve workspace packages and the `flagstage` umbrella are also built for npm under that version. The rest stay private. How to cut a tag is [RELEASING.md](RELEASING.md). CI does not create tags and nothing is published yet.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before a pull request. Commits need a Developer Certificate of Origin sign-off (`git commit -s`). The license is [Apache-2.0](LICENSE). Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.
