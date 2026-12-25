<!-- copy-review: required before announce -->

# Deploy on AWS

Edit `flagstage.config.json` and set `CFN_TEMPLATE_BUCKET` before running `./deploy.sh` with either image option. The template exceeds the CloudFormation inline size limit. Use an existing private S3 bucket in the stack region (us-east-1), separate from the sites bucket created by the stack.

```bash
export CFN_TEMPLATE_BUCKET=acme-deployment-templates
```

The AWS CLI uploads the template under `flagstage-core/templates/`. Grant the deployer `s3:PutObject` and `s3:GetObject` on that prefix and allow CloudFormation to read the object. No application role needs access to this bucket. The template contains no credential values.

Delegate the domain to the name servers the stack prints, unless you pass your own hosted zone. Nothing in this repository runs that script.

## Container images

No public image is released yet, so the template has no default for `ImageUri` or `LambdaImageUri`. Both are required. A deploy that leaves one out fails at parameter validation, before anything is created, and the message names the parameter. The same goes for an empty value or one with a space in it.

`./deploy.sh` stops with a message of its own when it has no images. Give it one of these:

```bash
./deploy.sh --build
```

builds both images from this checkout and pushes them to an ECR repository in your account, then deploys them. Or deploy images you already pushed to ECR in the same account and region:

```bash
IMAGE_URI=123456789012.dkr.ecr.<region>.amazonaws.com/flagstage:abc1234 \
LAMBDA_IMAGE_URI=123456789012.dkr.ecr.<region>.amazonaws.com/flagstage:abc1234-lambda \
./deploy.sh
```

The Lambda image is the `lambda` target of `docker/Dockerfile`, tagged beside the web image. To ship your own config, brand, and plugins without rebuilding Core, build both images as [consumer images](../consumer-images.md) on top of Core's.

Deploy the stack in us-east-1. CloudFront can only use a certificate from that region. The example config uses us-east-1.

The stack creates:

- A Route 53 hosted zone for `domain`, and the NS records to delegate. Skipped when you pass `HostedZoneId`. See [Existing hosted zone and certificate](#existing-hosted-zone-and-certificate).
- An ACM certificate for the domain and `*.domain`, validated in that zone. Skipped when you pass `CertificateArn`.
- A VPC with two public and two private subnets, no NAT gateway.
- One Fargate service for the web container, 1 vCPU and 2 GB, always on, with 100 GB of ephemeral disk. Go live downloads the snapshot onto that disk. Chat is one Lambda with 10 GB of ephemeral disk (the Lambda maximum; the default 512 MB is too small for the same download). Imports are one-off tasks in the same cluster, 2 vCPU and 4 GB unless an admin sets another size in the importer settings (see [Importing](../importing.md#sizing-the-import-task-on-aws)), on the public subnets. Each import task runs headless Chromium to render pages. The `ImportRender` parameter (`browser` by default, or `http`) sets `IMPORT_RENDER` on the task. The pause between two requests to the site being imported is an Admin importer setting (see [Importing](../importing.md)), not a stack parameter. Four pages render at a time, which fits in 4 GB; raise `IMPORT_RENDER_CONCURRENCY` only with a larger task.
- An application load balancer for the app hostname.
- RDS Postgres `db.t4g.micro`, 20 GB, encrypted, not public, with deletion protection on. See [Database and bucket deletion](#database-and-bucket-deletion).
- A private S3 bucket and a CloudFront distribution. Published sites are read from the bucket. The app is not on that path. The bucket is kept when the stack is deleted. One key value store holds each hostname's live prefix, `live/<site id>/`, and that site's redirects. The viewer-request function reads only that store.
- An SES domain identity and its three DKIM records in the zone.
- Bedrock invoke permission on the web task role and the chat Lambda role, and a Bedrock interface endpoint on the private subnets. The import task role can call `bedrock:InvokeModel` only for the importer decision model (default Claude Haiku 4.5, `global.anthropic.claude-haiku-4-5-20251001-v1:0`) and the foundation model behind it. The running import reads that model id from the database. The stack parameters `ImporterDecisionModelId` and `ImporterFoundationModelId` only scope the role. There is no model API key. The import task uses its public IP to reach Bedrock. The interface endpoint is for the chat Lambda.
- An optional budget topic. The admin usage log publishes one alert a month when an account crosses its budget.
- An alarm topic and five CloudWatch alarms. See [Alarms](#alarms).
- Three standard SSM Parameter Store `SecureString` parameters for the database password, database URL and auth secret.
- A log group.

The app is `https://{domain}`. A published site is `https://{slug}.{domain}`.

## Encrypted parameters

Use a unique stack `Name` in each account and region. The default is `flagstage`. The stack uses `/flagstage/{Name}/database-password`, `/flagstage/{Name}/database-url` and `/flagstage/{Name}/auth-secret`. Standard parameter storage has no monthly fee.

A deployment Lambda outside the VPC creates missing credentials on a new stack. It uses the AWS-managed SSM key, reads back the encrypted values with decryption enabled and never overwrites them. RDS resolves the password first. Once the database endpoint exists, the function builds the URL with certificate verification enabled. ECS injects the URL and auth secret into web and import tasks. The private chat worker receives the same values through a masked custom resource response and its existing encrypted Lambda environment. It needs no SSM endpoint. Treat access to Lambda configuration and permission to invoke the deployment function as access to secrets.

Allow the CloudFormation execution identity to read the password with `ssm:GetParameters` and decrypt it through SSM with `alias/aws/ssm`. The stack grants the deployment function permission to inspect this stack and its chat configuration and to read and create the three parameters. The ECS execution role reads only the URL and auth secret. Local environment settings are unchanged.

### Upgrading an existing stack

1. Back up the database and keep the previous image tags. Confirm the existing chat worker can connect and uses the current credentials. Pause credential changes and imports and wait for running imports to finish. Keep the same stack and `Name`. If the worker configuration is stale, reconcile it before deploying.
2. Deploy the new template with the current images first. Before RDS changes, the deployment function copies the worker's URL and auth secret, extracts the password from the URL and verifies all three copies. Missing worker values or conflicting parameters fail the update. New web and import tasks use a separate execution role. The new web role can pass it to imports. CloudFormation keeps the previous roles and credentials available until the service stabilizes and the update enters cleanup. Leave automatic rollback enabled. If you restrict which roles the deployer can pass, include `${Name}-web-task` and `${Name}-ssm-execution` alongside the existing roles.
3. Check `/api/ready`, sign in and run a chat and import before changing images. Do not print decrypted values. On failure, let the stack roll back, resolve conflicts and retry. After a successful migration, roll back application changes by deploying the previous images with the new template. Redeploying the old template could generate different credentials.

Parameters survive rollback and stack deletion. Keep them for recovery. If the database endpoint changes, reconcile the saved URL with the restored database before deployment. Remove retained parameters only after confirming that no stack or recovery depends on them.

## Database and bucket deletion

`DbDeletionProtection` defaults to `true`. While it is true, deleting the stack fails on the Postgres instance. Set it to `false` and update the stack before you delete that stack. `./deploy.sh` passes `DB_DELETION_PROTECTION` when the variable is set.

```bash
DB_DELETION_PROTECTION=false ./deploy.sh
```

Pass it on every deploy of that stack. A later deploy that leaves it out keeps the previous value.

Deleting the stack, or replacing the instance, takes a final snapshot of Postgres first. The snapshot stays in the account and is billed until you delete it. A replacement creates a new empty instance. Restore the snapshot to recover the previous data.

The sites bucket is retained. CloudFormation has no snapshot policy for S3. A stack delete leaves the bucket and its files, and a new stack creates a different bucket. The retained bucket is billed until you empty it and delete it.

When restoring a snapshot, use the retained database password and keep the auth secret so encrypted plugin settings remain readable.

## Existing hosted zone and certificate

By default the stack creates a hosted zone and a certificate, so the domain has to be delegated to the new name servers before the certificate validates and the stack comes up. An account that already has a zone, such as a subdomain zone under an existing parent that is already delegated, can skip both with two optional parameters. Leave a parameter empty for the default.

| Parameter        | Value                                                             | Effect                                                                                                                                         |
| ---------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `HostedZoneId`   | The id of a public Route 53 zone, such as `Z0123456789ABCDEFGHIJ` | No zone is created. The alias, wildcard, certificate validation, and DKIM records go into that zone. The `NameServers` output is not produced. |
| `CertificateArn` | An issued ACM certificate ARN, in the stack's region              | No certificate is created. CloudFront and the load balancer use that one.                                                                      |

`./deploy.sh` passes them from `HOSTED_ZONE_ID` and `CERTIFICATE_ARN`:

```bash
HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ ./deploy.sh --build
```

Before you use them:

- The zone has to be authoritative for `domain` on the public internet. A zone that exists but is not delegated passes template validation and never validates the certificate.
- The zone must not already hold a record for `domain`, `*.domain`, or the three SES DKIM names. The stack creates them, and CloudFormation fails the stack when they exist.
- A certificate you bring has to cover both `domain` and `*.domain`, and has to be in the region you deploy the stack to, which is the region named at the top of this page and the only one CloudFront reads certificates from. The same certificate serves the load balancer.
- Choose at the first deploy. Adding `HostedZoneId` to a stack that created its own zone deletes that zone and its name servers. Adding `CertificateArn` replaces the created certificate on CloudFront and the load balancer. Give the same values on every deploy, as with the origin route paths.

## Algolia-compatible endpoints

Search sends an Algolia admin key only to the site's exact Algolia hosts by default. To use a trusted proxy, set `FLAGSTAGE_ALGOLIA_ENDPOINTS` to its comma-separated origins in the web task, import task, and chat Lambda environments. A site cannot save or publish another origin. Leave the variable empty when every site uses Algolia directly.

## Redirects at the edge

Stored redirects stay in Postgres. Publish copies them into the key value store. A redirect key is the hostname plus the path. A query string is part of the key, so `/?p=ID` is its own redirect, and the same path on another hostname is another key. The value is the target path. The function answers 301 when a key matches. Otherwise it rewrites the request onto the published files. Keys for that site that are no longer in Postgres are deleted. The hostname prefix key has no slash and is left in place.

CloudFront limits one key value store to 5 MB (5,242,880 bytes). A key can be 512 bytes and a value 1 KB. One update accepts at most 50 keys. Those limits are not adjustable. Publish measures the site, including one copy of each redirect per hostname, and stops before going live if a key, a value, or that site's map would exceed the limit. The error names the limit. Nothing is written for that site when the check fails. When the web task can reach the store, it also stops before going live if the write would push the shared store over 5 MB.

The web task role can describe the store, list its keys, and update them. The import task role has no key value store access. A scheduled publish that runs in the chat Lambda checks the per-site limits before it moves the live pointer. The Lambda has no route to the CloudFront API, so the web task writes the keys and applies the shared-store check.

## Plugin edge rules and origin routes

A build writes the rules its plugins emit to `/_flagstage/edge.json`. After a site goes live, publish reads that file from the live prefix and writes it into the same key value store, under keys that carry the site's hostname. The viewer-request function reads them, so a rule applies on the deployed host, not only in preview and `pnpm dev:sites`. A redirect, a rewrite, and a query-string rewrite such as Pagination's `?offset=24` all work this way. A request is rewritten to the numbered file before CloudFront looks in its cache, so each page is cached under its own file.

| Key                 | Value                                            |
| ------------------- | ------------------------------------------------ |
| `@e:{host}`         | The kinds of rule the host has, from `r p w q o` |
| `@r:{host}{path}`   | `{status} {target}`, or `{status}q {target}`     |
| `@p:{host}{prefix}` | The same, for a pattern with one `*` at the end  |
| `@w:{host}{path}`   | The target path                                  |
| `@q:{host}{path}`   | JSON list of query-string rewrites for the path  |
| `@o:{host}`         | JSON list of origin routes, in order             |

A `q` after the status, as in `301q`, passes the visitor's query string on to the target, which is what `keepQuery` asks for. A `@p:` key is a redirect for a pattern with one `*` at the end of its path, such as `/old/*`. The key holds the path before the `*`, with its trailing slash, and `$1` in the target is the rest of the path. With `@p:` keys, the `@e:` value ends in the number of slashes in the deepest prefix, as in `pr3`. The function looks up each directory the request sits in, longest first and no deeper than that, so the longer pattern wins, and it never lets what `*` matched change the host of the target. These two are why the stack's function has to be redeployed before a site publishes a wildcard or `keepQuery` redirect: the previous function reads neither. Other patterns, a `?name=value` condition, and a `gone` rule are not compiled, and the Domains page refuses them on this host when you save.

Every key names one hostname, so a site's rules cannot reach another site on the distribution. A site with no rules has no keys, and publish deletes keys that no rule produces any more. The key and value limits above apply, and publish checks them before the site goes live, so a site whose rules do not fit stays on its old live tree. A site that has a redirect and a rewrite for the same path gets the redirect.

### Origin routes

An origin route keeps a path on an app you already run, such as a Next.js app, while Flagstage serves the rest of the host. A site lists routes in the Domains page, under Routing: a path (`/app` for one path, `/app/*` for everything under it) and an origin (`https://app.example.com`, with an optional port and no path). Routes are per site, saved in the site's draft, and go live with Go live. A route wins over a Flagstage page at the same path, and over redirects and rewrites. The first route that matches is used. At most 16 routes fit one site's key.

Two deployment shapes work.

**Flagstage compiles the routes into its own CloudFront distribution.** The stack has four parameters, `OriginRoutePath1` to `OriginRoutePath4`. Each is a CloudFront path pattern, such as `/app/*`, that becomes a cache behavior with caching off, every method allowed, and the viewer's headers, cookies, and query string passed on. The viewer-request function sends a request that matches a site's route to that site's origin, and the origin's status, headers, and body come back as they are. The behavior has no response function, so nothing rewrites them. Set the patterns when you deploy:

```bash
ORIGIN_ROUTE_PATHS="/app/*,/api/*" ./deploy.sh
```

Give the same value on every deploy, because a parameter that is left out goes back to empty. The patterns belong to the distribution, so every site shares them. A site reaches an origin only when its own routes say so, and a request for a path that no route of that site covers is served from the site. Every origin route path a site sets must sit inside one of the stack's patterns. A route outside them does not route: the site serves that path as if the route were not there. Only the pattern behaviors run the routing copy of the function (`OriginRouteFunction`, the same source with `ROUTE_ORIGINS` set to `true`). The default behavior caches by path alone, and a routed request keeps its path, so routing there could put one site's origin response in another site's cache entry. Its copy never switches origin. Keep the patterns wider than the routes, and add both `/app` and `/app/*` to cover a path and everything under it. Nothing checks a site's routes against the patterns, so a route that does not take effect gives no warning.

**Flagstage's bucket is an origin on a distribution you already run.** The existing distribution keeps the app as its default origin and its own behaviors. Add the sites bucket as a second origin with an origin access control, and add a behavior for the paths Flagstage serves. Attach the function in `infra/cloudfront/viewer-request.js` to that behavior as a viewer-request function, with the key value store the web task writes to (`CLOUDFRONT_KVS_ARN`, with `HOSTMAP_DRIVER=cloudfront-kvs`). The file as it is never switches origin. The bucket policy needs a statement that lets that distribution read `s3:GetObject`. In this shape the distribution's own behaviors decide which paths go to the app, so the Origin routes plugin is not needed. Redirects, rewrites, and query-string rewrites still come from the store.

The function's origin switch (`updateRequestOrigin`) is part of CloudFront Functions JavaScript 2.0. Nothing in the test suite calls CloudFront, so the first deploy of an origin route is worth one request through the real distribution.

## Alarms

Deploying the stack is enough. Failed chat turns, imports, and publishes are written on the existing error log as [CloudWatch embedded metric format](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Embedded_Metric_Format_Specification.html) in the `Flagstage` namespace. CloudWatch Logs turns those lines into metrics. There is no `PutMetricData` call. `LOG_LEVEL` must stay at `error` or more verbose (`info` is the default). `fatal` and `silent` drop the lines, and the failure alarms then see no data.

`AlarmEmail` is optional. Leave it empty and the topic has no subscription. Set it to an address to subscribe that address; the recipient has to confirm the message AWS sends. A pager can subscribe to the topic the stack prints.

Each alarm treats missing data as not breaching, so a quiet period does not page.

| Alarm              | Fires when                                                                 |
| ------------------ | -------------------------------------------------------------------------- |
| Failed chat turns  | `FailedChatTurns` sum is at least 1 in 5 minutes                           |
| Failed imports     | `FailedImports` sum is at least 1 in 5 minutes                             |
| Failed publishes   | `FailedPublishes` sum is at least 1 in 5 minutes                           |
| Chat Lambda errors | `AWS/Lambda` `Errors` for the chat function sum is at least 1 in 5 minutes |
| Web health         | Load balancer `UnHealthyHostCount` stays at least 1 for 3 minutes          |

The web alarm uses the target group's existing `GET /api/health` check. `UnHealthyHostCount` is that check, already published by the load balancer. A Route 53 health check would be another probe at about $0.50 a month, and a Synthetics canary is more. This alarm adds no probe.

Five standard alarms are about **$0.50** a month. The three failure metrics are about **$0.90**. Lambda and load balancer metrics are already included. The topic is free until it sends mail.

## Cost

About **$105 per month** in us-east-1 before traffic, model usage, and import tasks:

| Piece                                                  | About    |
| ------------------------------------------------------ | -------- |
| Fargate, 1 vCPU and 2 GB, always on                    | $36      |
| Fargate ephemeral disk, 80 GB above the 20 GB included | $6       |
| Application load balancer                              | $22      |
| Three public IPv4 addresses                            | $11      |
| RDS `db.t4g.micro`, 20 GB, encrypted                   | $13      |
| Bedrock interface endpoint, two AZs                    | $15      |
| S3, CloudFront, logs, secrets                          | $1       |
| Alarms and the three failure metrics                   | $1       |
| **Total**                                              | **$105** |

A NAT gateway is not included. The chat Lambda scales to zero unless `ProvisionedConcurrency` is 1. Import tasks and Bedrock usage are extra.
