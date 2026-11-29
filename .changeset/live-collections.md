---
"@flagstage/plugins": minor
---

Add the Live feed plugin for rapidly updated collections such as a live blog. Posts publish as individual dated pages. The plugin builds a newest-first `posts.json` feed with static segments for older posts, so publishing one post writes the post, the feed head, and at most one new segment. A browser module polls the feed on an interval, shows new posts once each without a reload, and loads older posts from the static files.
