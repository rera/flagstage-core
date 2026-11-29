<!-- copy-review: required before announce -->

# Single virtual machine

`docker compose up` is an evaluation install. It is not the supported production layout. There is no failover. Published files are not served by the app. `pnpm dev:sites` can show them locally. On AWS they go from S3 to CloudFront.

Use it to try an import. For a real deployment, use `./deploy.sh`.

Search sends an Algolia admin key only to the site's exact Algolia hosts by default. If this install uses a trusted Algolia-compatible proxy, set `FLAGSTAGE_ALGOLIA_ENDPOINTS` in every Flagstage server process to a comma-separated list of its origins. A site cannot save or publish another origin. Leave it empty when sites use Algolia directly.
