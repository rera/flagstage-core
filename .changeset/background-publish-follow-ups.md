---
"@flagstage/publish": minor
"@flagstage/web": minor
---

Tighten background publishes. A run that was failed as stale stops before its next phase instead of overlapping the run that replaces it. A scheduled publish or revert waits for a publish that is still running, and a site delete is refused until it ends. Every site list and the site switcher now fail a dead run, so a site no longer shows Publishing until someone opens it. A Go live from a page opened before the site went live is refused, with a notice, when the site has since published a different version. Failing a dead run and settling its site is one statement, so a site no longer stays Publishing beside a failed run when requests reap at once.
