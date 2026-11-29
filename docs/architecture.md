<!-- copy-review: required before announce -->

# Architecture

```mermaid
flowchart TB
  staff[Staff browser] --> alb[Application load balancer]
  alb --> web[Web container]
  web --> pg[(Postgres)]
  web --> chatFn[Chat Lambda]
  web --> importTask[Import task]
  chatFn --> pg
  chatFn --> s3[S3 snapshots and sessions]
  importTask --> pg
  importTask --> s3
  web --> s3
  visitors[Site visitors] --> cf[CloudFront]
  cf --> s3
```

One web container stays up. It serves the app, signs people in, and starts work. It does not run the editor.

Chat is one container-image Lambda. Each turn loads the draft and the OpenCode session from S3, runs OpenCode 2.2.7 headless, and writes the draft and the session back. The transcript lives in Postgres. Progress is a `NOTIFY` that the web relays over server-sent events. The page also polls every 2 seconds. Near the 15-minute limit the Lambda checkpoints and starts another invocation.

Imports are one-off Fargate tasks from the same web image, started with `RunTask` and the command `import`. The task writes pages found, pages done, and skipped pages onto the import row. Locally, with no cluster set, the web process runs that same function in the background.

Each snapshot keeps editor source as a manifest, `.flagstage/source.json`, that maps each path to the sha256 of its bytes. The bytes are blobs under `blobs/<site id>/`, shared by every snapshot of the site, so an edit uploads the files it changed and the manifest, not the whole tree. A snapshot from before manifests keeps its `src/` tree and is read as it was. The first edit on top of it stores the full tree once. Each snapshot also keeps a manifest of its public files, `.flagstage/manifest.json`, that maps each output path to the sha256 of the built bytes. The built bytes are blobs in the same pool, so a page with no includes is stored once for both source and output. Include directives stay in the source and are stitched at build time.

CloudFront reads one prefix per site, `live/<site id>/`, whatever the snapshot is. Publish and rollback write only the files whose hash differs from what that tree holds, delete the files that left, and invalidate those paths. A page that did not change keeps its cache key. `live-state/<site id>.json` records what the tree holds so the next publish can compute the difference. The app is not on that path. Publish also copies the site's redirects into the key value store the hostname map uses. The viewer-request function returns a 301 for a stored path, including a query string such as `/?p=ID`. Previews of the current draft are auth-gated at `/sites/<id>/live` and read the snapshot's blobs through its manifest. A snapshot from before this layout keeps its `out/` tree, or its files at the prefix root, and publishing or rolling back to it copies from there.

Plugins extend that build. `buildSite` reads `.flagstage/plugins.json` from the source and runs the build hooks of the plugins that are on: it indexes each page, transforms it, and writes the files a plugin generates, an edge rules file, and the browser loader. A site with no such plugin builds as before. Plugin routes are the one place a plugin runs on request. They are served by the web container under `/p/{siteId}/{pluginId}/`, because published sites are static files. See [Write a plugin](plugins.md).

## Agent isolation

The Lambda role can call Bedrock and the snapshot bucket. The editor subprocess receives the task-role credential URI and the region. It does not receive `DATABASE_URL` or static access keys.

## What is intentionally absent

- No Redis and no always-on worker.
- No billing, plans, or a review queue.
- No phone-home telemetry.
- No registrar automation. Operators create DNS records from a checklist.
