# Upgrading

Take a backup first. Migrations are forward-only, so the previous image may not start against a database the new image has already migrated. See [backup and restore](backup-restore.md).

Read `CHANGELOG.md` before you roll forward. [0.1.0](../CHANGELOG.md) is unreleased and has no breaking changes.

## Application

1. Pin an image tag or a git revision. Do not deploy `latest` and then expect to know what you are running.
2. Run `./deploy.sh` again. It deploys the public image pinned in that version's template. A fork that built its own image runs `./deploy.sh --build`.
3. The new web container applies migrations at startup, behind one Postgres advisory lock, before it serves traffic. Chat and import tasks do not migrate.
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

## Rolling back

Redeploy the previous image only if that image's schema matches the database. If the new version ran a migration, restore the backup instead of starting the old image against the new schema. Published snapshots are files in the bucket or `FS_STORAGE_DIR`. Restoring the database without those files, or the files without the database, leaves sites pointing at missing snapshots.

There is no phone-home and no automatic upgrade.
