---
"@flagstage/config": minor
"@flagstage/core": minor
"@flagstage/db": minor
"@flagstage/importer": minor
"@flagstage/web": minor
---

Admin under Settings, Importer, which only a platform admin can open or change, sets the AWS import task's CPU and memory, render concurrency, and idle wait. They are passed to `RunTask` as overrides, so large crawls can run on a bigger task. The defaults are unset and keep the size the stack deploys. A run whose import task has stopped is now marked failed with the stop reason when the site page is opened or its status is polled, instead of staying "running". The web task role gains `ecs:DescribeTasks` for its own cluster.
