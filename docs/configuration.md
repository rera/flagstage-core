<!-- copy-review: required before announce -->

# Configuration

Flagstage Core reads configuration from the environment. The schema in
`packages/config` validates it at boot and prints every problem at once.
This page is generated from that schema. Do not edit it by hand.
Regenerate it with `pnpm docs:config`.

Secrets have no production default. A placeholder `BETTER_AUTH_SECRET` is
rejected when `NODE_ENV=production`.

Organization name, domain, the first admin, the Bedrock model, the region,
the SES from-address, and the brand live in `flagstage.config.json` at the
repository root. `flagstage.config.schema.json` is the schema. The auth
secret is not in that file. The stack creates it as a SecureString in SSM Parameter Store.

The importer decision model is a platform setting in the database, not an
environment variable. The default is Claude Haiku 4.5 on Bedrock.

How many page files one change may edit by hand is also a platform setting
in the database, not an environment variable. The default is 8. Pages
written by the site-edit tools do not count toward it.

How many pages and assets one import may copy are platform settings too,
edited in Admin under Settings, Importer. The defaults are 5,000 pages and
20,000 assets. A scripted or CI-driven import can raise or lower them for
the run with `IMPORT_MAX_PAGES` and `IMPORT_MAX_ASSETS`, or with
`--max-pages` and `--max-assets` on `flagstage import`. The flag wins over the
variable, and the variable wins over the Admin setting. Link depth stays
`IMPORT_MAX_DEPTH`.

The pause between two requests to the site an import reads is a platform
setting too, in the same place. It is a whole number of milliseconds from 0 to
60000. Blank means the default, 200, which is at most 5 requests a second. 0
turns the pacing off, so use it only on a site you run. There is no
environment variable or stack parameter for it.

The size of the AWS import task, how many pages it renders at once, and the
idle wait are platform settings as well, in Admin under Settings, Importer.
Only a platform admin can change them. They override the task definition and
`IMPORT_RENDER_CONCURRENCY` and `IMPORT_RENDER_TIMEOUT_MS` for imports the web
app starts on AWS. See [Importing](importing.md#sizing-the-import-task-on-aws).

The public crawler renders pages in headless Chromium by default
(`IMPORT_RENDER=browser`), so content that a script adds is imported. Set
`IMPORT_RENDER=http` to read only the HTML the server sends.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | `` | Postgres connection string. Required at boot. Add `?sslmode=verify-full&sslrootcert=/path/ca.pem` for TLS. Without `sslmode` the connection is not encrypted. |
| `BETTER_AUTH_SECRET` | yes | `` | Session signing secret. At least 32 characters. Required. Never commit a production value. |
| `APP_URL` | yes | `` | Public origin of the app, including scheme and no trailing slash. |
| `STORAGE_DRIVER` | no | `fs` | Where snapshots and media are stored. fs for local disk, s3 for any S3-compatible store. |
| `S3_BUCKET` | no | `` | Bucket name. Required when STORAGE_DRIVER=s3. |
| `S3_REGION` | no | `` | Region for the S3 client. Required when STORAGE_DRIVER=s3. |
| `S3_ENDPOINT` | no | `` | Optional S3-compatible endpoint. Leave unset for AWS. |
| `S3_FORCE_PATH_STYLE` | no | `0` | Set to 1 for S3-compatible stores that require path-style addressing. |
| `FS_STORAGE_DIR` | no | `.data/storage` | Directory used when STORAGE_DRIVER=fs. |
| `HOSTMAP_DRIVER` | no | `fs` | How the live hostname map is stored. fs writes a JSON file. cloudfront-kvs writes a CloudFront KeyValueStore. |
| `CLOUDFRONT_KVS_ARN` | no | `` | KeyValueStore ARN. Required when HOSTMAP_DRIVER=cloudfront-kvs. |
| `CLOUDFRONT_DISTRIBUTION_ID` | no | `` | Distribution id. When set, publish invalidates changed keys on this distribution. Required when DOMAINS_DRIVER=cloudfront-tenants. |
| `CLOUDFRONT_CONNECTION_GROUP_ENDPOINT` | no | `` | Connection group endpoint operators CNAME to. Shown on the DNS checklist. Required when domains use CloudFront. |
| `CLOUDFRONT_CONNECTION_GROUP_ID` | no | `` | Connection group id for new distribution tenants. Required when DOMAINS_DRIVER=cloudfront-tenants. |
| `DOMAINS_DRIVER` | no | `none` | none records DNS targets only. cloudfront-tenants also creates a distribution tenant per site. |
| `AI_MODEL_SMALL` | no | `amazon.nova-micro-v1:0` | Bedrock model id for short replies. The editor uses the model in flagstage.config.json. |
| `AGENT_MODEL` | no | `amazon.nova-micro-v1:0` | Bedrock model id passed to OpenCode for site edits. |
| `AGENT_TIMEOUT_SEC` | no | `600` | Hard timeout for one agent turn, in seconds. |
| `MAIL_FROM` | no | `` | From address for SES. Defaults to sesFrom in flagstage.config.json. |
| `FORM_NOTIFY_EMAIL` | no | `` | Optional addresses that receive a form submission. Separate several with commas. A form's own notify list is included too. |
| `EMAIL_PASSWORD_ENABLED` | no | `1` | Set to 0 to turn off email and password sign-in. |
| `IMPORT_MAX_DEPTH` | no | `6` | Default link depth for an import. |
| `IMPORT_MAX_PAGES` | no | `` | Page cap for imports run by this process. Overrides the Admin setting, and the CLI flag --max-pages overrides this. A whole number from 1 to 1,000,000. Unset uses the Admin setting. |
| `IMPORT_MAX_ASSETS` | no | `` | Asset cap for imports run by this process. Overrides the Admin setting, and the CLI flag --max-assets overrides this. A whole number from 1 to 10,000,000. Unset uses the Admin setting. |
| `IMPORT_RENDER` | no | `browser` | How the public crawler reads pages. browser renders each page in headless Chromium, so content a script adds is imported. http reads the HTML the server sends and runs no scripts. The CLI flag --render overrides this. |
| `IMPORT_RENDER_CONCURRENCY` | no | `4` | Pages one import renders at the same time in browser mode. Clamped to 1-16. Each page costs memory, so raise it only with more memory on the import task. |
| `IMPORT_RENDER_TIMEOUT_MS` | no | `10000` | How long browser mode waits for a page to stop making requests before it takes the page as it is, in milliseconds. |
| `IMPORT_RENDER_NO_SANDBOX` | no | `0` | Set to 1 to start Chromium without its own sandbox. Needed where the container cannot create user namespaces, such as AWS Fargate. The container is then the only isolation around the browser. |
| `FLAGSTAGE_SKILLS_ENABLED` | no | `true` | Enable account and site Skills pages and editing. Disabling keeps saved skills. |
| `ANALYTICS_ENABLED` | no | `1` | Default for new sites. A site can turn analytics off. When off, the beacon is not injected. |
| `LOG_LEVEL` | no | `info` | pino level: fatal, error, warn, info, debug, trace, or silent. |
| `METRICS_TOKEN` | no | `` | Bearer token required by /api/metrics. When unset, the endpoint responds 404. |
| `FLAGSTAGE_ALGOLIA_ENDPOINTS` | no | `` | Comma-separated origins that Search may use instead of Algolia's own hosts. The server may send a site's Algolia admin key to these origins. Empty by default. |
| `PLUGIN_SECRETS_KEY` | no | `` | Key that encrypts plugin secrets, such as a search provider's admin key, before they are stored. 32 bytes, base64. When unset, a key is derived from BETTER_AUTH_SECRET, so rotating that secret makes stored plugin secrets unreadable until they are entered again. |
| `NODE_ENV` | no | `development` | development, test, or production. Production refuses placeholder secrets. |

## Sidebar links

The optional `shellNav` object in `flagstage.config.json` appends links after
the built-in account and site links. By default there are no extra links
and All sites opens the current account's list. Set `sitesHref` to override
that destination. Use root-relative paths or HTTP(S) URLs without credentials.
Site templates substitute URL-encoded identifiers in the path, query or fragment.
Icons are optional sidebar icon names. Unknown names use a fallback icon.

```json
{
  "shellNav": {
    "sitesHref": "/directory",
    "extraAccountLinks": [{ "label": "Help", "href": "https://help.example.org" }],
    "extraSiteLinks": [
      { "label": "Reports", "hrefTemplate": "/reports/{accountSlug}/{siteId}", "icon": "analytics" }
    ]
  }
}
```

## Drivers

- `STORAGE_DRIVER=fs` stores bytes on disk. Compose uses this so a local checkout needs no object store.
- `STORAGE_DRIVER=s3` talks to AWS or any S3-compatible endpoint (`S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`).
- `HOSTMAP_DRIVER=fs` writes the live hostname map next to the files. `cloudfront-kvs` updates a CloudFront KeyValueStore. Publish writes that site's redirects into the same store.
- `DOMAINS_DRIVER=none` still builds the DNS checklist. `cloudfront-tenants` creates or updates a distribution tenant and its managed certificate, then reads that status into the checklist.
- Chat runs OpenCode in one Lambda. OpenCode uses the amazon-bedrock provider and the task role. There is no model API key.

## Telemetry

There is no telemetry. The app does not check for updates and does not send usage anywhere.
