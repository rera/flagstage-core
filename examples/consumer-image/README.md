# Consumer image example

A downstream project's own config, brand, and plugins on top of a Flagstage Core image, with no fork and no rebuild of Core. The Dockerfile is the whole recipe. See [Consumer images](../../docs/consumer-images.md).

`acme-banner` is a site-private plugin that Core loads from the `plugins` list in `flagstage.config.json`.
