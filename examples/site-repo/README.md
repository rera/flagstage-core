# Site repo example

A site repository that installs Flagstage from its published packages and adds one plugin that belongs to that site. Nothing is forked from Core. Copy this directory to start your own site repository.

The plugin is a `scoreboard`. It shows live results from a partner scores API on any page that has one. It stands in for any site-only feature: it has settings, a server-side key, a proxy route, a browser module, and a `discover` function. The partner API (`api.scores.example.com`) is made up. Replace it with the API you use.

## What is here

| Path                     | What it is                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| `package.json`           | One dependency, `flagstage`. Its version is the Core version of this site.                     |
| `flagstage.config.json`  | Site configuration. `plugins` lists the plugin modules Flagstage loads at start.               |
| `plugins/scoreboard.mjs` | The site-private plugin. Plain Node ESM, so the host can load it. Types come from JSDoc.       |
| `site/`                  | The site source: pages, `_inc/` fragments, and `.flagstage/plugins.json`, the per-site config. |
| `src/site.ts`            | Registers the configured plugins and builds `site/` with `flagstage/sitebuild`.                |
| `src/main.ts`            | `npm start`: build `site/` into `out/`.                                                        |
| `src/scoreboard.test.ts` | The plugin's tests, on `node:test`.                                                            |

## How the plugin fits together

- `flagstage.config.json` lists `./plugins/scoreboard.mjs`. Every Flagstage process loads it before it reads the plugin registry: the web app, an import, a build, and the admin pages. See [Write a plugin](../../docs/plugins.md#site-private-plugins-in-a-consuming-site-repo).
- The module exports a function that gets `z` and `definePlugin` from the host (`PLUGIN_API_VERSION = 1`). It imports nothing at run time. `// @ts-check` and `import("flagstage/plugins")` types check it in this repository.
- `discover` turns an empty `<div class="scoreboard" data-event="...">` found in an import into a `<!--#scoreboard event="..." -->` directive. `transform` expands the directive at build time, and `client` adds the browser module that fills it in.
- A site turns the plugin on in its Plugins page. The page draws the settings form from the plugin's zod schema, and the site owner enters the `api_key` secret there. The secret is stored encrypted for that site and is only read by the plugin's route.
- The route is served by the app at `{appOrigin}/p/{siteId}/scoreboard/results/{event}`. The upstream host is fixed in the plugin, and the key is added on the server.
- `site/.flagstage/plugins.json` is the per-site config. It is part of every snapshot, so it is versioned, previewed, published, and rolled back with the site.

## Run it

```bash
npm install
npm test        # compile, then run the plugin's tests
npm start       # build site/ into out/
```

`npm run typecheck` checks the TypeScript and the plugin without emitting files.

To see it in a running Flagstage, point a local Core at this repository's config, so the plugin loads, and turn it on for a site:

```bash
FLAGSTAGE_CONFIG=/path/to/site-repo/flagstage.config.json pnpm dev    # from a Core checkout
```

The Plugins page of a site lists Scoreboard. Turn it on, save the key, and the draft preview and the live host (`pnpm dev:sites`) show the scoreboard. To run the plugin in the container image, build a thin image on top of the Core image, as described in [Write a plugin](../../docs/plugins.md#site-private-plugins-in-a-consuming-site-repo).

## Create a site repo from this

1. Copy this directory to a new repository, and rename the package in `package.json`.
2. Edit `flagstage.config.json` for the site: domain, organization, admin email, and brand.
3. Replace `plugins/scoreboard.mjs` with your plugins, and list each one under `plugins`. Give every plugin a unique `id`.
4. Keep site content, templates, and `.flagstage/plugins.json` under `site/`.
5. Keep secrets out of the repository. A key the plugin needs on the server is a plugin secret, entered in the admin UI for each site.

## Pin a version and upgrade

The site depends on `flagstage`, the umbrella package. It installs every `@flagstage/*` package at one version, so the Core version of the site is one line:

```json
"dependencies": { "flagstage": "0.1.0" }
```

Pin an exact version (`npm install --save-exact flagstage@0.1.0`) so a build never moves on its own. To upgrade, change that one line, run `npm install` and `npm test`, and read `CHANGELOG.md` first, because Core is 0.x and a minor version can change an exported function. Commit the change in a small pull request. Roll back by reverting it.

A plugin states the plugin API version it was written for (`apiVersion`, or none for the current one). A host refuses a plugin written for a newer version and names both.

If the site also deploys Core from a pinned tag, as the [README](../../README.md#using-flagstage-core-as-a-dependency) describes, keep that tag and the `flagstage` version equal.

Until the first release is published, install from tarballs built in a Core checkout. See [Try it before a release](../../docs/packages.md#try-it-before-a-release). CI does exactly that: `node script/check-consumer.mjs` packs every package, installs the tarballs into a copy of this directory with npm, compiles it with the plugin, and runs `npm start` and `npm test`.
