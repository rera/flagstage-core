---
"@flagstage/plugins": minor
"@flagstage/publish": minor
"@flagstage/importer": minor
"@flagstage/core": minor
"@flagstage/storage": minor
---

Embeds run in core and work with any service that supports oEmbed. Write `<!--#embed url="https://..." title="..." -->` where media goes. Core knows YouTube, Vimeo, Spotify, SoundCloud, Dailymotion, and Loom, and for any other address publish reads the page's `application/json+oembed` link. Publish asks each service once, keeps the answer for the site for 30 days, copies the thumbnail into the site at `assets/embed/`, and writes a facade: a link with the thumbnail, title, and service, and a play button after consent that loads the player only when pressed. No frame, third-party image, or oEmbed request is in a published page. Players use `youtube-nocookie.com` and Vimeo `dnt=1` by default. The service's markup is never used: only a title, a thumbnail, and an `https` player address on a host the service is known to serve from are kept, and every request goes through the importer's public-address guard, with 200 lookups per publish, four at a time. An address that cannot be resolved keeps a link card. The importer's HTML steps gain an embed step that turns known services' iframes into `#embed` lines. The Embeds plugin keeps its id and settings, and `providers` now limits embeds to the services it lists (empty allows any). `@flagstage/core` now owns the public-address fetch guard (`publicFetch`, `isPrivateAddress`), which the importer re-exports. The `#clip` and `#embed` example in the plugin guide is fixed.
