<!-- copy-review: required before announce -->

# Deploy on AWS

Edit `flagstage.config.json` and deploy in us-east-1. The app and published sites each have a CloudFront distribution using the same ACM certificate.

## Prepare the deployment bucket

Before creating the stack, choose a unique bucket name. Use an existing private deployment bucket in the same account and region or create one as follows. Keep this bucket separate from published sites.

```bash
export CFN_TEMPLATE_BUCKET=acme-deployment-templates
aws s3api create-bucket --bucket "$CFN_TEMPLATE_BUCKET" --region us-east-1
aws s3api put-public-access-block --bucket "$CFN_TEMPLATE_BUCKET" \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-versioning --bucket "$CFN_TEMPLATE_BUCKET" --versioning-configuration Status=Enabled
```

Allow up to 15 minutes for first-time versioning to propagate. The script checks versioning and all four public access blocks. The deployer needs `s3:GetBucketVersioning`, `s3:GetBucketPublicAccessBlock`, `s3:ListBucket` and object read/write including `s3:GetObjectVersion` under `flagstage-core/templates/` and `flagstage-core/web/`. Allow the CloudFormation deployment identity to read those objects and versions. Runtime roles need no deployment bucket permissions.

The deployer also needs `s3:GetBucketPolicy` and, for a bucket without a policy, `s3:PutBucketPolicy`. The script creates a read grant for `lambda.amazonaws.com` scoped to this account's `flagstage-web` revisions and the `flagstage-core/web/` prefix. With an existing policy it prints the missing statement for you to merge and stops before upload. Keep both the grant and object versions for as long as a revision references them. Removing either permanently fails that revision. New uploads use S3-managed encryption. For previously uploaded KMS-encrypted versions, also allow Lambda to decrypt with the key. See [Lambda deployment package access](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-code-s3.html).

Grant the stack execution identity permission to manage Lambda Web Functions, revisions, endpoints, resource policies and network connectors, including `lambda:PassNetworkConnector`, and to pass the execution and connector roles to Lambda. For connector setup, allow the stack identity to describe subnets and security groups and to create the Lambda service-linked role if absent. The connector role can create and tag interfaces and allocate and associate public IP addresses. The web role reads two encrypted parameters and retains the application permissions for publishing, signing in, schedules, chat and imports.

## Package the web app

Use Arm64 Linux with glibc, Node 24, pnpm, zip, unzip, Python 3, AWS CLI v2 and a local PostgreSQL 17 login with permission to create databases. Keep build credentials out of Next.js public variables. Install dependencies with `pnpm install --frozen-lockfile`. Set the connection for a local test server, adjusting the example to match your login.

```bash
export WEB_SMOKE_DATABASE_URL=postgres://postgres@127.0.0.1/postgres
script/package-web.sh
```

Deployment runs this step automatically. It builds standalone Next.js, packages traced dependencies, static files, branding, configuration, migrations and the RDS certificate bundle, and rejects archives extracting to 512,000,000 bytes or more. It creates a temporary database, checks Sharp, boots the extracted app, signs in, reads a site event and drops that database. The result is `dist/web.zip`. A consumer image overlay does not customize this ZIP. Put web configuration and assets in the checkout used for packaging.

## Traffic changes and recovery

The deploy script uploads the verified ZIP under its SHA-256 digest and pins the S3 version in an immutable revision. CloudFormation creates the revision before assigning it 100% of the production endpoint. The endpoint uses IAM authentication. CloudFront signs origin requests while forwarding browser authorization, cookies and query strings. App caching is disabled. A stack probe requests `/api/ready` through CloudFront before first DNS cutover and after revision switches. This checks startup, migrations, database access and a storage round trip. Keep automatic stack rollback enabled. On updates users may see errors during the probe if a revision cannot start.

The deployer needs a current AWS CLI with `lambda-microvms`, permission to list managed MicroVM image versions, `ecr:DescribeImages` for tagged images and write access under `flagstage-core/import/`. Allow CloudFormation to manage MicroVM images and pass the build role. The script resolves the Chromium image digest and uploads a ZIP containing a Dockerfile. Lambda pulls the private image, starts the worker and calls its readiness hook before taking a snapshot. The build role reads the ZIP and container layers. It cannot read application credentials.

Each web revision pins an active MicroVM image version. Its role can pass the import runtime role and a network connector, start workers, create short-lived tokens for port 8080, check status and terminate workers. Maintenance can list workers in the region and clean up abandoned instances of this image. Reserve the image for this stack. See [Lambda MicroVM lifecycle and authentication](https://docs.aws.amazon.com/lambda/latest/dg/microvms-launching.html).

If creating a hosted zone, delegate it **while the stack is waiting for certificate validation**. Read the physical hosted zone ID from the stack resources and use `aws route53 get-hosted-zone --id "$ZONE_ID"` to find the name servers. With an existing zone, pass `HOSTED_ZONE_ID` as described below.

1. Save the successful outputs `WebPackageKey`, `WebPackageVersion`, `WebRevisionId` and both worker image references. Retain those S3 versions.
2. Check `/api/ready` over HTTPS on the app domain and confirm both checks report `ok`. Confirm an unsigned request directly to `WebOrigin` is denied. Sign in, reload an admin page and verify the session persists. On a fresh stack use the one-time bootstrap link in the web logs.
3. Open a site and watch `/api/sites/{siteId}/events` in browser developer tools. Start chat and confirm events arrive before the connection closes. Dispatch an import and confirm a single MicroVM starts and reports progress. Approve a change, close the app and verify the publish job completes and the public hostname updates. Schedule a publish and revert, leave the app idle and verify the live files, redirects and edge rules after the next maintenance run.
4. If a stack update fails, wait for rollback and check stack events and web logs. For a later application rollback set `WEB_KEY` and `WEB_VERSION` to the saved pair, set `IMAGE_URI` and `LAMBDA_IMAGE_URI` to compatible images and rerun `./deploy.sh` with the same stack options. This checks the object version and creates a fresh revision without rebuilding. Repeat the checks above and unset the two web overrides. Restoring code does not undo database migrations.

## Container images

Rebuild both images for this upgrade. Earlier releases lack the MicroVM server and Lambda publish handler.

`./deploy.sh` stops with a message of its own when it has no images. Give it one of these:

```bash
./deploy.sh --build
```

builds both amd64 images from this checkout (use a Docker builder with amd64 support) and pushes them to an ECR repository in your account, then deploys them. Or deploy images you already pushed to ECR in the same account and region:

```bash
IMAGE_URI=123456789012.dkr.ecr.<region>.amazonaws.com/flagstage:abc1234 \
LAMBDA_IMAGE_URI=123456789012.dkr.ecr.<region>.amazonaws.com/flagstage:abc1234-lambda \
./deploy.sh
```

The Lambda image is the `lambda` target of `docker/Dockerfile`. Chat, publishing and maintenance share it. The default target supplies Chromium for the import image. To ship custom configuration, branding or plugins, build both as [consumer images](../consumer-images.md).

Deploy the stack in us-east-1. CloudFront can only use a certificate from that region. The example config uses us-east-1.

The stack creates:

- A Route 53 hosted zone for `domain`, and the NS records to delegate. Skipped when you pass `HostedZoneId`. See [Existing hosted zone and certificate](#existing-hosted-zone-and-certificate).
- An ACM certificate for the domain and `*.domain`, validated in that zone. Skipped when you pass `CertificateArn`.
- A VPC with two public and two private subnets. One public NAT gateway provides private Lambda functions with outbound access to CloudFront and the MicroVM APIs. Budget for hourly charges and traffic. An outage in its availability zone interrupts that access.
- A Node 24 Lambda Web Function behind CloudFront. It scales to zero and may have a cold start. The endpoint caps scaling at four environments with eight concurrent requests each to limit database pressure. Long-lived event streams occupy request slots.
- Manual publishing invokes a separate Lambda asynchronously. The overview tracks progress and offers a retry after failures. Queued jobs have ten minutes to start. Publish and maintenance invocations have a 15-minute runtime limit and 10 GB of temporary disk.
- EventBridge Scheduler targets the publish function for new scheduled publishes and reverts. Existing schedules targeting chat continue working. Every ten minutes the publish function takes a database lock for analytics, domain checks, stalled jobs, missed schedules and edge updates. Budget for these runs even without web traffic.
- Separate web and import VPC connectors use both public subnets, the Lambda security group for private Postgres and service-managed public addresses for internet access.
- Chat uses a Lambda with 10 GB of temporary disk. Each [import](../importing.md#sizing-the-import-task-on-aws) gets a new MicroVM with headless Chromium. Set `ImportRender` to `http` to skip rendering.
- RDS PostgreSQL 17 on `db.t4g.micro`, 20 GB, encrypted, private, with deletion protection on. RDS selects a supported minor release for new instances. See [Database and bucket deletion](#database-and-bucket-deletion).
- A private S3 bucket and a CloudFront distribution. Published sites are read from the bucket. The app is not on that path. The bucket is kept when the stack is deleted. One key value store holds each hostname's live prefix, `live/<site id>/`, and that site's redirects. The viewer-request function reads only that store.
- An SES domain identity and its three DKIM records in the zone.
- Bedrock invoke permission on the web function role and the chat Lambda role, and a Bedrock interface endpoint on the private subnets. The import runtime role can call `bedrock:InvokeModel` only for the importer decision model (default Claude Haiku 4.5, `global.anthropic.claude-haiku-4-5-20251001-v1:0`) and the foundation model behind it. The running import reads that model id from the database. The stack parameters `ImporterDecisionModelId` and `ImporterFoundationModelId` only scope the role. There is no model API key. The functions and importer use the interface endpoint.
- An optional budget topic. The admin usage log publishes one alert a month when an account crosses its budget.
- An alarm topic and four CloudWatch alarms. See [Alarms](#alarms).
- Three standard SSM Parameter Store `SecureString` parameters for the database password, database URL and auth secret.
- A log group.

The app is `https://{domain}`. A published site is `https://{slug}.{domain}`.

## Encrypted parameters

Use a unique stack `Name` in each account and region. The default is `flagstage`. The stack uses `/flagstage/{Name}/database-password`, `/flagstage/{Name}/database-url` and `/flagstage/{Name}/auth-secret`. Standard parameter storage has no monthly fee.

A deployment Lambda creates missing credentials using the AWS-managed SSM key and verifies the decrypted values. RDS resolves the password first. The deployment function then builds the URL with certificate verification enabled. The web function loads the URL and auth secret at startup and sets the CA path for its ZIP. Imports retrieve the same two values after dispatch. Chat and publishing receive them through a masked custom resource response and encrypted Lambda environments. Treat access to Lambda configuration and permission to invoke the deployment function as access to secrets.

Allow the CloudFormation execution identity to read the password with `ssm:GetParameters` and decrypt it through SSM with `alias/aws/ssm`. The deployment function can inspect this stack and its chat configuration and read and create the three parameters. Local environment settings are unchanged.

### Upgrading an existing stack

1. Back up the database and keep the previous image tags. Confirm the existing chat worker can connect and uses the current credentials. Pause credential changes and imports and wait for running imports to finish. Keep the same stack and `Name`. If the worker configuration is stale, reconcile it before deploying.
2. Drain publishing and pause new jobs during the switch. Deploy the new images together. Before RDS changes, the deployment function copies the existing chat worker’s URL and auth secret, extracts the password and verifies all three parameters. Missing worker values or conflicting parameters fail the update. Keep the previous deployment available until the update succeeds.
3. Follow the traffic and recovery checks above. Avoid restoring a template from before the parameter migration, which could generate different credentials.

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
| `CertificateArn` | An issued ACM certificate ARN, in the stack's region              | No certificate is created. Both CloudFront distributions use it.                                                                               |

`./deploy.sh` passes them from `HOSTED_ZONE_ID` and `CERTIFICATE_ARN`:

```bash
HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ ./deploy.sh --build
```

Before you use them:

- The zone has to be authoritative for `domain` on the public internet. A zone that exists but is not delegated passes template validation and never validates the certificate.
- The zone must not already hold a record for `domain`, `*.domain`, or the three SES DKIM names. The stack creates them, and CloudFormation fails the stack when they exist.
- A certificate you bring has to cover both `domain` and `*.domain`, and has to be in the region you deploy the stack to, which is the region named at the top of this page and the only one CloudFront reads certificates from.
- Choose at the first deploy. Adding `HostedZoneId` to a stack that created its own zone deletes that zone and its name servers. Adding `CertificateArn` replaces the created certificate on both CloudFront distributions. Give the same values on every deploy, as with the origin route paths.

## Algolia-compatible endpoints

Search sends an Algolia admin key only to the site's exact Algolia hosts by default. To use a trusted proxy, set `FLAGSTAGE_ALGOLIA_ENDPOINTS` to its comma-separated origins in the web function, import MicroVM, and chat Lambda environments. A site cannot save or publish another origin. Leave the variable empty when every site uses Algolia directly.

## Redirects at the edge

Stored redirects stay in Postgres. Publish copies them into the key value store. A redirect key is the hostname plus the path. A query string is part of the key, so `/?p=ID` is its own redirect, and the same path on another hostname is another key. The value is the target path. The function answers 301 when a key matches. Otherwise it rewrites the request onto the published files. Keys for that site that are no longer in Postgres are deleted. The hostname prefix key has no slash and is left in place.

CloudFront limits one key value store to 5 MB (5,242,880 bytes). A key can be 512 bytes and a value 1 KB. One update accepts at most 50 keys. Those limits are not adjustable. Publish measures the site, including one copy of each redirect per hostname, and stops before going live if a key, a value, or that site's map would exceed the limit. The error names the limit. Nothing is written for that site when the check fails. When the web function can reach the store, it also stops before going live if the write would push the shared store over 5 MB.

The web, publish and chat roles can describe the store, list its keys and update them. The importer has no key value store access. Maintenance retries missed updates.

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

**Flagstage's bucket is an origin on a distribution you already run.** The existing distribution keeps the app as its default origin and its own behaviors. Add the sites bucket as a second origin with an origin access control, and add a behavior for the paths Flagstage serves. Attach the function in `infra/cloudfront/viewer-request.js` to that behavior as a viewer-request function, with the key value store the web function writes to (`CLOUDFRONT_KVS_ARN`, with `HOSTMAP_DRIVER=cloudfront-kvs`). The file as it is never switches origin. The bucket policy needs a statement that lets that distribution read `s3:GetObject`. In this shape the distribution's own behaviors decide which paths go to the app, so the Origin routes plugin is not needed. Redirects, rewrites, and query-string rewrites still come from the store.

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

## Cost

Web execution scales to zero. Budget for the connector's public IPv4 addresses even when idle, RDS, the Bedrock interface endpoint, DNS, alarms, storage and retained deployment versions. Traffic, Web Function execution, chat, imports and model usage add variable costs. The chat Lambda scales to zero unless `ProvisionedConcurrency` is 1.
