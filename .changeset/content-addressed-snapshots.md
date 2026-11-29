---
"@flagstage/storage": minor
"@flagstage/agent": minor
"@flagstage/importer": minor
"@flagstage/publish": minor
"@flagstage/web": minor
---

Store a snapshot's editor source as a manifest of path to content hash over shared blobs. An edit uploads the files it changed and a manifest instead of rewriting the whole `src/` tree. Snapshots stored as a `src/` tree are still read, and the first edit on top of one stores the full tree once. Earlier images cannot read snapshots this version writes, so pause edits during the deploy and do not roll the image back afterwards. See `docs/upgrading.md`.
