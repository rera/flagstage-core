import { ENV_FIELDS } from "./fields";

export function renderConfigurationMarkdown(): string {
  const rows = ENV_FIELDS.map((field) => {
    const required = field.requirement === "always" ? "yes" : "no";
    const fallback = "defaultValue" in field ? (field.defaultValue ?? "") : "";
    return `| \`${field.name}\` | ${required} | \`${fallback}\` | ${field.description} |`;
  }).join("\n");

  return `<!-- copy-review: required before announce -->

# Configuration

Flagstage Core reads configuration from the environment. The schema in
\`packages/config\` validates it at boot and prints every problem at once.
This page is generated from that schema. Do not edit it by hand.
Regenerate it with \`pnpm docs:config\`.

Secrets have no production default. A placeholder \`BETTER_AUTH_SECRET\` is
rejected when \`NODE_ENV=production\`.

Organization name, domain, the first admin, the Bedrock model, the region,
the SES from-address, and the brand live in \`flagstage.config.json\` at the
repository root. \`flagstage.config.schema.json\` is the schema. The auth
secret is not in that file. The stack creates it as a SecureString in SSM Parameter Store.

The importer decision model is a platform setting in the database, not an
environment variable. The default is Claude Haiku 4.5 on Bedrock.

How many page files one change may edit by hand is also a platform setting
in the database, not an environment variable. The default is 8. Pages
written by the site-edit tools do not count toward it.

How many pages and assets one import may copy are platform settings too,
edited in Admin under Settings, Importer. The defaults are 5,000 pages and
20,000 assets. A scripted or CI-driven import can raise or lower them for
the run with \`IMPORT_MAX_PAGES\` and \`IMPORT_MAX_ASSETS\`, or with
\`--max-pages\` and \`--max-assets\` on \`flagstage import\`. The flag wins over the
variable, and the variable wins over the Admin setting. Link depth stays
\`IMPORT_MAX_DEPTH\`.

The pause between two requests to the site an import reads is a platform
setting too, in the same place. It is a whole number of milliseconds from 0 to
60000. Blank means the default, 200, which is at most 5 requests a second. 0
turns the pacing off, so use it only on a site you run. There is no
environment variable or stack parameter for it.

The size of the AWS import task, how many pages it renders at once, and the
idle wait are platform settings as well, in Admin under Settings, Importer.
Only a platform admin can change them. They override the task definition and
\`IMPORT_RENDER_CONCURRENCY\` and \`IMPORT_RENDER_TIMEOUT_MS\` for imports the web
app starts on AWS. See [Importing](importing.md#sizing-the-import-task-on-aws).

The public crawler renders pages in headless Chromium by default
(\`IMPORT_RENDER=browser\`), so content that a script adds is imported. Set
\`IMPORT_RENDER=http\` to read only the HTML the server sends.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
${rows}

## Sidebar links

The optional \`shellNav\` object in \`flagstage.config.json\` appends links after
the built-in account and site links. By default there are no extra links
and All sites opens the current account's list. Set \`sitesHref\` to override
that destination. Use root-relative paths or HTTP(S) URLs without credentials.
Site templates substitute URL-encoded identifiers in the path, query or fragment.
Icons are optional sidebar icon names. Unknown names use a fallback icon.

\`\`\`json
{
  "shellNav": {
    "sitesHref": "/directory",
    "extraAccountLinks": [{ "label": "Help", "href": "https://help.example.org" }],
    "extraSiteLinks": [
      { "label": "Reports", "hrefTemplate": "/reports/{accountSlug}/{siteId}", "icon": "analytics" }
    ]
  }
}
\`\`\`

## Drivers

- \`STORAGE_DRIVER=fs\` stores bytes on disk. Compose uses this so a local checkout needs no object store.
- \`STORAGE_DRIVER=s3\` talks to AWS or any S3-compatible endpoint (\`S3_ENDPOINT\`, \`S3_FORCE_PATH_STYLE\`).
- \`HOSTMAP_DRIVER=fs\` writes the live hostname map next to the files. \`cloudfront-kvs\` updates a CloudFront KeyValueStore. Publish writes that site's redirects into the same store.
- \`DOMAINS_DRIVER=none\` still builds the DNS checklist. \`cloudfront-tenants\` creates or updates a distribution tenant and its managed certificate, then reads that status into the checklist.
- Chat runs OpenCode in one Lambda. OpenCode uses the amazon-bedrock provider and the task role. There is no model API key.

## Telemetry

There is no telemetry. The app does not check for updates and does not send usage anywhere.
`;
}
