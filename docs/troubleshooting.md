# Troubleshooting

## The app exits immediately

The log prints `Invalid configuration` and one line per variable. Compare with `.env.example`. Production refuses a placeholder `BETTER_AUTH_SECRET`.

## `/api/health` is 200 and `/api/ready` is 503

Read the `checks` object. `db` means Postgres is unreachable. `storage` means the filesystem or bucket rejected a write.

## Mail never arrives

Invites and password resets are sent with SES. `sesFrom` in `flagstage.config.json` is the from address.

## An import cannot reach the site

The importer refuses private addresses. The source has to answer on port 80 or 443 with a public DNS name.

## A publish is slow or did not finish

The site overview shows the phase a publish is in. A failed publish says where it stopped, and Retry runs it again. When the publish stopped at `updating the site's address at the edge`, the site's files are already live, and Retry only writes the address at the edge again. A publish interrupted by a restart or deploy shows as running for about two minutes. The next page view after that fails it with a message that says it was interrupted, and Retry runs it again. The web log has one `publish step` line per phase with `step`, `durationMs`, and `siteId`, so the slow phase is the line with the large `durationMs`. `copying files` is `sync-live`, `clearing the cache` is `invalidate-cdn`, and `updating the site's address at the edge` is `host-map`. A `publish finished` line carries the run's status and total duration. A failed run also writes a `publish failed` error line with the full error, which counts toward the `FailedPublishes` metric.
