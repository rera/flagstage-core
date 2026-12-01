export type EnvRequirement = "always" | "optional";

export type EnvField = {
  name: string;
  description: string;
  requirement: EnvRequirement;
  secret: boolean;
  example: string;
  defaultValue?: string;
};

/**
 * Single source for environment variables. The zod schema and
 * docs/configuration.md are both derived from this list.
 */
export const ENV_FIELDS = [
  {
    name: "DATABASE_URL",
    description:
      "Postgres connection string. Required at boot. Add `?sslmode=verify-full&sslrootcert=/path/ca.pem` for TLS. Without `sslmode` the connection is not encrypted.",
    requirement: "always",
    secret: true,
    example: "postgres://flagstage:flagstage@localhost:5432/flagstage"
  },
  {
    name: "BETTER_AUTH_SECRET",
    description:
      "Session signing secret. At least 32 characters. Required. Never commit a production value.",
    requirement: "always",
    secret: true,
    example: "replace-me-with-32-chars-minimum-secret"
  },
  {
    name: "APP_URL",
    description: "Public origin of the app, including scheme and no trailing slash.",
    requirement: "always",
    secret: false,
    example: "http://localhost:3000"
  },
  {
    name: "STORAGE_DRIVER",
    description:
      "Where snapshots and media are stored. fs for local disk, s3 for any S3-compatible store.",
    requirement: "optional",
    secret: false,
    example: "fs",
    defaultValue: "fs"
  },
  {
    name: "S3_BUCKET",
    description: "Bucket name. Required when STORAGE_DRIVER=s3.",
    requirement: "optional",
    secret: false,
    example: "flagstage-core"
  },
  {
    name: "S3_REGION",
    description: "Region for the S3 client. Required when STORAGE_DRIVER=s3.",
    requirement: "optional",
    secret: false,
    example: "us-east-1"
  },
  {
    name: "S3_ENDPOINT",
    description: "Optional S3-compatible endpoint. Leave unset for AWS.",
    requirement: "optional",
    secret: false,
    example: ""
  },
  {
    name: "S3_FORCE_PATH_STYLE",
    description: "Set to 1 for S3-compatible stores that require path-style addressing.",
    requirement: "optional",
    secret: false,
    example: "0",
    defaultValue: "0"
  },
  {
    name: "FS_STORAGE_DIR",
    description: "Directory used when STORAGE_DRIVER=fs.",
    requirement: "optional",
    secret: false,
    example: ".data/storage",
    defaultValue: ".data/storage"
  },
  {
    name: "HOSTMAP_DRIVER",
    description:
      "How the live hostname map is stored. fs writes a JSON file. cloudfront-kvs writes a CloudFront KeyValueStore.",
    requirement: "optional",
    secret: false,
    example: "fs",
    defaultValue: "fs"
  },
  {
    name: "CLOUDFRONT_KVS_ARN",
    description: "KeyValueStore ARN. Required when HOSTMAP_DRIVER=cloudfront-kvs.",
    requirement: "optional",
    secret: false,
    example: ""
  },
  {
    name: "CLOUDFRONT_DISTRIBUTION_ID",
    description:
      "Distribution id. When set, publish invalidates changed keys on this distribution. Required when DOMAINS_DRIVER=cloudfront-tenants.",
    requirement: "optional",
    secret: false,
    example: ""
  },
  {
    name: "CLOUDFRONT_CONNECTION_GROUP_ENDPOINT",
    description:
      "Connection group endpoint operators CNAME to. Shown on the DNS checklist. Required when domains use CloudFront.",
    requirement: "optional",
    secret: false,
    example: ""
  },
  {
    name: "CLOUDFRONT_CONNECTION_GROUP_ID",
    description:
      "Connection group id for new distribution tenants. Required when DOMAINS_DRIVER=cloudfront-tenants.",
    requirement: "optional",
    secret: false,
    example: ""
  },
  {
    name: "DOMAINS_DRIVER",
    description:
      "none records DNS targets only. cloudfront-tenants also creates a distribution tenant per site.",
    requirement: "optional",
    secret: false,
    example: "none",
    defaultValue: "none"
  },
  {
    name: "AI_MODEL_SMALL",
    description:
      "Bedrock model id for short replies. The editor uses the model in flagstage.config.json.",
    requirement: "optional",
    secret: false,
    example: "amazon.nova-micro-v1:0",
    defaultValue: "amazon.nova-micro-v1:0"
  },
  {
    name: "AGENT_MODEL",
    description: "Bedrock model id passed to OpenCode for site edits.",
    requirement: "optional",
    secret: false,
    example: "amazon.nova-micro-v1:0",
    defaultValue: "amazon.nova-micro-v1:0"
  },
  {
    name: "AGENT_TIMEOUT_SEC",
    description: "Hard timeout for one agent turn, in seconds.",
    requirement: "optional",
    secret: false,
    example: "600",
    defaultValue: "600"
  },
  {
    name: "MAIL_FROM",
    description: "From address for SES. Defaults to sesFrom in flagstage.config.json.",
    requirement: "optional",
    secret: false,
    example: "Flagstage <noreply@sites.example.com>"
  },
  {
    name: "FORM_NOTIFY_EMAIL",
    description:
      "Optional addresses that receive a form submission. Separate several with commas. A form's own notify list is included too.",
    requirement: "optional",
    secret: false,
    example: "leads@example.com"
  },
  {
    name: "EMAIL_PASSWORD_ENABLED",
    description: "Set to 0 to turn off email and password sign-in.",
    requirement: "optional",
    secret: false,
    example: "1",
    defaultValue: "1"
  },
  {
    name: "IMPORT_MAX_DEPTH",
    description: "Default link depth for an import.",
    requirement: "optional",
    secret: false,
    example: "6",
    defaultValue: "6"
  },
  {
    name: "IMPORT_MAX_PAGES",
    description:
      "Page cap for imports run by this process. Overrides the Admin setting, and the CLI flag --max-pages overrides this. A whole number from 1 to 1,000,000. Unset uses the Admin setting.",
    requirement: "optional",
    secret: false,
    example: "25000"
  },
  {
    name: "IMPORT_MAX_ASSETS",
    description:
      "Asset cap for imports run by this process. Overrides the Admin setting, and the CLI flag --max-assets overrides this. A whole number from 1 to 10,000,000. Unset uses the Admin setting.",
    requirement: "optional",
    secret: false,
    example: "100000"
  },
  {
    name: "IMPORT_HOST_INTERVAL_MS",
    description:
      "Milliseconds the public crawler waits between two requests to the site it imports, across all of its workers. 200 means at most 5 requests a second, which is 100 minutes for 20,000 pages and 10,000 files. A whole number from 0 to 60000. 0 turns the pacing off, so use it only on a site you run. Applies to imports run by this process. On AWS the ImportHostIntervalMs stack parameter sets it on the import task.",
    requirement: "optional",
    secret: false,
    example: "200",
    defaultValue: "200"
  },
  {
    name: "IMPORT_RENDER",
    description:
      "How the public crawler reads pages. browser renders each page in headless Chromium, so content a script adds is imported. http reads the HTML the server sends and runs no scripts. The CLI flag --render overrides this.",
    requirement: "optional",
    secret: false,
    example: "browser",
    defaultValue: "browser"
  },
  {
    name: "IMPORT_RENDER_CONCURRENCY",
    description:
      "Pages one import renders at the same time in browser mode. Clamped to 1-16. Each page costs memory, so raise it only with more memory on the import task.",
    requirement: "optional",
    secret: false,
    example: "4",
    defaultValue: "4"
  },
  {
    name: "IMPORT_RENDER_TIMEOUT_MS",
    description:
      "How long browser mode waits for a page to stop making requests before it takes the page as it is, in milliseconds.",
    requirement: "optional",
    secret: false,
    example: "10000",
    defaultValue: "10000"
  },
  {
    name: "IMPORT_RENDER_NO_SANDBOX",
    description:
      "Set to 1 to start Chromium without its own sandbox. Needed where the container cannot create user namespaces, such as AWS Fargate. The container is then the only isolation around the browser.",
    requirement: "optional",
    secret: false,
    example: "0",
    defaultValue: "0"
  },
  {
    name: "ANALYTICS_ENABLED",
    description:
      "Default for new sites. A site can turn analytics off. When off, the beacon is not injected.",
    requirement: "optional",
    secret: false,
    example: "1",
    defaultValue: "1"
  },
  {
    name: "LOG_LEVEL",
    description: "pino level: fatal, error, warn, info, debug, trace, or silent.",
    requirement: "optional",
    secret: false,
    example: "info",
    defaultValue: "info"
  },
  {
    name: "METRICS_TOKEN",
    description: "Bearer token required by /api/metrics. When unset, the endpoint responds 404.",
    requirement: "optional",
    secret: true,
    example: ""
  },
  {
    name: "FLAGSTAGE_ALGOLIA_ENDPOINTS",
    description:
      "Comma-separated origins that Search may use instead of Algolia's own hosts. The server may send a site's Algolia admin key to these origins. Empty by default.",
    requirement: "optional",
    secret: false,
    example: ""
  },
  {
    name: "PLUGIN_SECRETS_KEY",
    description:
      "Key that encrypts plugin secrets, such as a search provider's admin key, before they are stored. 32 bytes, base64. When unset, a key is derived from BETTER_AUTH_SECRET, so rotating that secret makes stored plugin secrets unreadable until they are entered again.",
    requirement: "optional",
    secret: true,
    example: ""
  },
  {
    name: "NODE_ENV",
    description: "development, test, or production. Production refuses placeholder secrets.",
    requirement: "optional",
    secret: false,
    example: "development",
    defaultValue: "development"
  }
] as const satisfies readonly EnvField[];

export type EnvName = (typeof ENV_FIELDS)[number]["name"];

export const PLACEHOLDER_SECRETS = new Set([
  "replace-me-with-32-chars-minimum-secret",
  "change-me",
  "secret",
  "password"
]);
