---
"@flagstage/config": minor
"@flagstage/publish": minor
"@flagstage/importer": minor
"@flagstage/cli": minor
"@flagstage/web": minor
"@flagstage/worker": minor
---

`IMPORT_HOST_INTERVAL_MS`, or the `ImportHostIntervalMs` stack parameter on AWS, sets the pause between two requests to the site an import reads, from 0 to 60000 milliseconds. The default stays 200, which is at most 5 requests a second however many workers there are. `IMPORT_RENDER_TIMEOUT_MS` is held to 60 seconds, the limit Admin already enforces, so one page that never goes quiet cannot hold a render worker for minutes. The first publish of an import no longer builds the snapshot's output a second time unless that build left an embed as a link, which took a site of 20,000 pages from running out of memory on the 2 GB web task to finishing in under a minute. `packages/importer/bench/import-scale.ts` measures the import and the first publish on a synthetic site and is not part of `pnpm test`.
