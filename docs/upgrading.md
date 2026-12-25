# Upgrading

Take a backup first. Migrations are forward-only, so the previous image may not start against a database the new image has already migrated. See [backup and restore](backup-restore.md).

Read `CHANGELOG.md` before you roll forward. [0.1.0](../CHANGELOG.md) is unreleased and has no breaking changes.

## Application

For the first AWS update to SSM Parameter Store, follow [the credential migration steps](self-hosting/aws.md#upgrading-an-existing-stack) before changing images.

1. Pin an image tag or a git revision. Do not deploy `latest` and then expect to know what you are running.
2. Set `CFN_TEMPLATE_BUCKET` to an existing private versioned S3 bucket in the stack region, [prepare the web build](self-hosting/aws.md#package-the-web-app) and run `./deploy.sh` again. There is no published image yet, so build and push your own with `./deploy.sh --build`, or pass `IMAGE_URI` and `LAMBDA_IMAGE_URI` for images you already pushed. See [Deploy on AWS](self-hosting/aws.md#container-images).
3. The new web revision applies migrations at startup, behind one Postgres advisory lock, before it serves traffic. Chat, import and publish workers do not migrate. Rebuild the Core image for the new publish command before switching web traffic.
4. Wait until `GET /api/ready` returns 200. `/api/health` only means the process is up. `/api/ready` means it can reach the database.

On the evaluation compose file:

```bash
docker compose pull
docker compose up -d
```

That file is not the production layout. On AWS, upgrading is running `./deploy.sh` for the new version. This repository does not deploy from CI.

## Snapshot source manifests

From the version that stores a snapshot's source as a manifest, an edit, a skill save, or an import writes `.flagstage/source.json` and shared blobs instead of a `src/` tree. Earlier images read only `src/`, so to them such a snapshot is a site with no files.

1. While `./deploy.sh` runs, the old web task and the new chat function can both be up for a few minutes. Ask editors not to chat, save skills, or import until `/api/ready` on the new version returns 200. If an edit made during the deploy dropped pages, undo it. Its parent snapshot is unchanged.
2. Do not redeploy an earlier image once this version has written snapshots. Restore the backup instead, the same as after a migration.

## Publishing to a stable live prefix

A published site is served from `live/<site id>/` in the bucket instead of a new `snapshots/.../out/` prefix for each publish. What to know when you upgrade to the version that adds it:

1. The viewer-response function in the template learns the `/live/` prefix. Without it, files under `live/` are served without the cache headers that function sets. The template makes the web revision and the chat function wait for that function, so one `./deploy.sh` run publishes it before any new code can publish. If you roll out the image some other way, update the stack first.
2. Nothing else is needed. The first publish after the upgrade writes the whole site into the live prefix, points the hostname at it, and does not invalidate the CDN, because nothing was cached under the new prefix. That one publish is the only one whose cost follows the size of the site. Until a site is published again, its hostname keeps serving the prefix it already had.

Publishing to the same prefix is not atomic: while a large publish runs, a visitor can get a mix of old and new files. Files that pages depend on are written before the pages, and removals come last.

If the stack update rolls back after a site was published to `live/`, that site keeps working. The earlier viewer-request function only puts the hostname's prefix in front of the path. The earlier viewer-response function does not set cache headers under `live/`, so those files get CloudFront's default caching until the site is published again from the restored version, which moves it back to a snapshot prefix.

## The first edit on a site that already exists

A site imported before these versions has its source as a `src/` tree and no build index. Its first edit reads the whole tree once, stores it as a manifest of content-addressed files, builds the whole site once to write the index, and writes the analytics beacon into every page if the snapshot has no record of it. That edit costs what every edit used to. The edits after it cost what they change.

## Plugins

Migration `0011_plugin_secret` adds the `plugin_secret` table for plugin secrets. It applies at startup like any migration. Plugin secrets are encrypted with `PLUGIN_SECRETS_KEY`, or with a key derived from `BETTER_AUTH_SECRET` when that is unset. Set `PLUGIN_SECRETS_KEY` before the first secret is stored if you expect to rotate the auth secret, because rotating the auth secret makes secrets stored with the derived key unreadable until they are entered again.

An import now writes `.flagstage/plugins.json` and `.flagstage/discovery.json` into the snapshot when the registered plugins find something. Sites imported earlier have neither file, and build as before.

## Alerts in core, and no `chrome.json`

Migration `0012_site_alerts` adds the `site_alert` table. It applies at startup like any migration.

1. Every public page now loads `/_flagstage/alerts.js`, and the build writes that file. The first build of each site after the upgrade is a full build, and each HTML page is stored once more, because it no longer matches its source byte for byte. Publish writes every page the first time. The pages after that change only what was edited. Pages that are live from before the upgrade do not load the script, so an alert shows on a site only once the site has been published after the upgrade. A rollback, or a scheduled take-down, to a snapshot published before the upgrade brings back pages without the script, and alerts stop showing until the next publish.
2. `_content/chrome.json`, the `chrome` schema, the Feeds plugin's `header`, `footer`, and `alerts` settings, and the `ChromeFeed` and `NavItem` types are removed. A saved `.flagstage/plugins.json` that still has the old settings loads without error, and the keys are ignored. The next publish of a site with Feeds on removes `chrome.json` from the live tree. If something reads that file, publish it from a plugin in the site's own repository first.
3. Alerts in the old `alerts` setting are not carried over. Add them again on the site's Schedule page before the publish that removes `chrome.json` from the live tree, or an alert disappears for a while. See [Alerts](alerts.md#move-from-the-feeds-plugin).
4. The admin page `Scheduled` is now `Schedule`, at `/a/<account>/sites/<site>/schedule`. `/scheduled` redirects to it.

## Branding

Migration `0015_brand_settings` adds the `brand_settings` table. It applies at startup like any migration. Nothing changes until a platform admin saves branding. The page title now comes from the brand, and the invite email subject reads `You are invited to <product name>`. See [Branding](branding.md).

## Reset links and profiles

Migration `0016_user_profile` adds the nullable `first_name`, `last_name`, and `avatar_key` columns to `user`. It applies at startup like any migration. People created earlier keep their `name`, and the Profile page splits it until they save. "Forgot password?" now emails a single-use link instead of a new password, and `flagstage user reset-password` prints the new password without emailing it. See the [FAQ](faq.md).

## Invitation-only sign-up

Email and password sign-up is closed. The sign-up endpoint refuses every request, so anything that created accounts by calling it no longer works. A new person now chooses their password on the invitation page, the first admin still comes from `adminEmail`, and `flagstage admin add` still creates an admin. Existing accounts and sign-in are unchanged, and nobody has to change a password. A password chosen from now on, on the invitation page, the reset page, or Profile, has to meet the [password rules](faq.md#what-are-the-password-rules). There is no setting to turn sign-up back on. See [Invite account admins](account-admins.md).

## Rolling back

Redeploy the previous image only if that image's schema matches the database. If the new version ran a migration, restore the backup instead of starting the old image against the new schema. Published snapshots are files in the bucket or `FS_STORAGE_DIR`, and the live tree is a copy of one of them. Restoring the database without those files, or the files without the database, leaves sites pointing at missing snapshots.

There is no phone-home and no automatic upgrade.
