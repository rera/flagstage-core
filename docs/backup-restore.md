# Backup and restore

## Database

The CloudFormation stack turns on 7 days of automated RDS backups. For a copy you can move:

```bash
pg_dump "$DATABASE_URL" --format=custom --file=flagstage.dump
pg_restore --clean --if-exists --dbname="$DATABASE_URL" flagstage.dump
```

The stack also takes a final snapshot when the database instance is deleted or replaced. Deletion protection is on by default, so a stack delete stops on the instance until `DbDeletionProtection` is `false` and the stack has been updated. The snapshot remains after the stack is gone. See [Database and bucket deletion](self-hosting/aws.md#database-and-bucket-deletion).

## Files

Snapshot bytes live in the storage driver: `blobs/`, `snapshots/` (manifests), `live/` and `live-state/`. They go together. A bucket with manifests and no `blobs/` cannot be read. The CloudFormation sites bucket is retained when the stack is deleted, so copy it before you empty it. For S3, enable versioning (the module does) and sync:

```bash
aws s3 sync s3://your-bucket ./site-files
aws s3 sync ./site-files s3://your-bucket
```

For the filesystem driver, copy `FS_STORAGE_DIR`.

## One site

`flagstage site export <slug> --out site.tgz` writes the current published snapshot. The archive holds `content.json` (site, snapshot, and the file list) and `files/` with the public bytes visitors receive. Editor source stays in the snapshot store. The site must already be published.

## Operator reminder

`flagstage backup` prints the commands above for the storage driver you configured. It does not dump the database and it does not call AWS.
