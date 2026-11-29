# What happens when

Six cases for the builder. Chat runs in one Lambda. The web container only starts that work and relays progress.

## A turn near the 15-minute cap

The Lambda sets a deadline 14 minutes out. When less than a minute remains, or the editor times out, it writes the draft files and the OpenCode session to S3 and returns. It then starts another invocation with the same message. The transcript stays in Postgres. The site page shows "Saving this turn and continuing in a new run."

## Two people editing

A site holds one draft lock. The lock is the person who started the turn, and it lasts until that turn finishes or 15 minutes pass. The second person sees "Someone else is editing this site." Their message is stored and the editor does not run.

## How much of a site an edit loads

An edit loads the snapshot's manifest, not the site. The editor starts with a few files and reads others through its tools. When it finishes, the files whose bytes differ from the snapshot are the edit: they are uploaded as blobs, and the new snapshot's manifest is the parent's with those changes. The build keeps an index of which pages name which includes and of the dated pages the listings use. It rebuilds the changed pages, the pages that name a changed include, and the listings, and nothing else. The first edit on a site from before these manifests reads the whole site once to write its manifest and a first index.

## Undoing one edit, and undoing a publish

Each edit writes a new snapshot and points the draft at it. The snapshot is a manifest of the site's source files plus a stitched copy for preview. Only files whose bytes changed are uploaded, and an older snapshot's manifest still points at its own bytes, so it stays readable. Undo this edit points the draft at that snapshot's parent. The published site does not move. Publish compares the draft's public files with what the site's live tree holds, copies the files that changed into it, deletes the ones that left, and invalidates those paths in the CDN. The hostname always points at that one live tree, so pages that did not change keep their cached copies. Undo a publish makes the same comparison against the earlier snapshot and writes back the files that differ. It does not rebuild. The draft can still be the newer edit.

## A fresh Lambda restoring the session

The Lambda reads `sites/<id>/session/` from S3. A finished marker of `ok` means the files are the draft to continue. If the marker is missing while other files are there, the session is treated as unreadable. The turn starts from the current draft snapshot, and the prompt includes the last few transcript lines.

## A cold start

Provisioned concurrency defaults to 0, so the first message after idle waits for the Lambda to start. The web returns as soon as the invoke is accepted. The page follows the thread over the existing event stream and a two-second poll. Set the stack parameter `ProvisionedConcurrency` to 1 when that wait is too long.

## A scheduled publish

Publish can go live later. The builder's Schedule control, or a chat line such as "publish this Friday at 9am", pins the current draft snapshot and a time in the site's time zone. The zone starts as UTC and is set from the browser the first time someone saves a schedule. An optional revert time republishes the snapshot that was live just before that scheduled publish. Later edits do not change a pinned snapshot. Cancel and reschedule are on the site's Schedule page, which also lists the site's [alerts](../alerts.md) in the same time order. The old `/scheduled` address redirects to it.

On AWS, EventBridge Scheduler creates a one-time schedule that invokes the chat Lambda with the schedule id. The Lambda calls the same publish path as the button. Locally, the web process checks for due schedules every five seconds. That publish writes the site's redirects into the CloudFront key value store. A stored path, including `/?p=ID`, answers 301. A site that would exceed the store limits does not go live. A run is idempotent: a missing snapshot or one that is already live is skipped, and a second delivery does not publish again. Each publish or revert is a row in the version history and the usage log. There are no recurring schedules and no notifications.

## Mobile preview

Below 800 pixels the preview pane is hidden. Chat stays on the page, with an Open preview link to the same draft full screen. Desktop keeps chat on the left and the live preview on the right. The preview reloads when the draft snapshot changes.
