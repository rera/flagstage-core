---
"@flagstage/storage": minor
"@flagstage/publish": minor
"@flagstage/sitebuild": minor
"@flagstage/agent": minor
"@flagstage/importer": minor
"@flagstage/web": minor
"@flagstage/cli": minor
---

Publish and roll back by writing only what changed. A site is served from one stable prefix, `live/<site id>/`. Built files are stored once by content hash, a publish copies the files whose hash differs and invalidates only those paths, and a page that did not change keeps its CDN cache key. Update the CloudFormation stack before the first publish: the viewer-response function learns the new prefix. See Upgrading.
