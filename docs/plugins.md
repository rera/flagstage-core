# Write a plugin

A plugin adds one capability to a site: a pager, an embed, a tag manager, a search connector, a proxy to a partner API. Core ships some. A consuming site repo can add its own, and an importer can hand the plugin a part of the site it is importing.

`registerPlugin` works like `registerImporter`. A plugin has an id, a label, a settings schema, and hooks. Every hook is optional.

- [Anatomy](#anatomy)
- [The hooks](#the-hooks)
- [Settings and the admin page](#settings-and-the-admin-page)
- [Per-site config](#per-site-config)
- [Secrets](#secrets)
- [Routes](#routes)
- [Browser modules and consent](#browser-modules-and-consent)
- [Edge rules](#edge-rules)
- [Editor tools and skills](#editor-tools-and-skills)
- [Import discovery](#import-discovery)
- [Plugins that ship with Core](#plugins-that-ship-with-core)
- [Site-private plugins in a consuming site repo](#site-private-plugins-in-a-consuming-site-repo)
- [Plugin API version](#plugin-api-version)
- [Test a plugin](#test-a-plugin)
- [What is not wired yet](#what-is-not-wired-yet)

## Anatomy

```ts
import { registerPlugin, z } from "@flagstage/plugins";

export const banner = registerPlugin({
  id: "banner",
  label: "Banner",
  description: "A notice at the top of every page.",
  settings: z.object({
    text: z.string().default("").describe("What the banner says."),
    dismissible: z.boolean().default(true)
  }),
  hooks: {
    transform(html, _page, { settings }) {
      if (!settings.text) return html;
      return html.replace("<body>", `<body><div class="banner">${settings.text}</div>`);
    }
  }
});
```

- `id` is lowercase letters, digits, and dashes, and starts with a letter.
- `settings` is a zod schema. Give every field a default, so `settings.parse({})` works. Registration fails otherwise.
- `defaultEnabled` is false unless you set it. A site turns a plugin on in its Plugins page.
- `priority` orders plugins that touch the same page, and wins an import conflict. The default is 0.
- `version` is a string. Bump it when `discover` learns something new, so a re-import can say what is new.

Import `z` from `@flagstage/plugins`. It is the host's zod. A plugin with its own copy of zod works too.

Registering an id that is already present replaces the plugin. Call `registerPlugin` in every process that builds a site, runs an import, or serves the admin pages. The built-in plugins register when `@flagstage/plugins` loads.

## The hooks

| Hook              | When it runs                     | What it returns                                   |
| ----------------- | -------------------------------- | ------------------------------------------------- |
| `index`           | Each public page, during a build | Extra facts for that page's index record          |
| `generate`        | After every page has passed      | Files built from the whole index                  |
| `transform`       | Each public page, during a build | The page's HTML as the output should have it      |
| `edge`            | After `generate`                 | Redirects and rewrites for the host               |
| `client`          | Once per build                   | Browser modules, run after consent                |
| `consentDefaults` | Once per build                   | Consent categories that are on before a choice    |
| `publish`         | After a snapshot goes live       | A summary line, and state kept for the next run   |
| `routes`          | At request time                  | Server routes, such as a proxy                    |
| `agentTools`      | When the editor starts           | Tools the editor can call                         |
| `skills`          | When a plugin is turned on       | Skill files for the site                          |
| `adminPage`       | When the Plugins page draws      | Tabs, permissions, a description                  |
| `discover`        | During an import                 | Whether a page, or a part of it, is this plugin's |
| `importHints`     | After discovery, once per plugin | The plugin's config for the site                  |

Build hooks are synchronous. `publish` is asynchronous and runs on the server, after the live files are updated. A build is `buildSite` in `@flagstage/sitebuild`, and it runs from publish, import, and the editor. A site with no plugin that has a build hook builds exactly as before.

`ctx.settings` is the plugin's settings after the schema filled in defaults. `ctx.site` is `{ siteId, appOrigin }`.

### `index` and `generate`

Core reads every public page once and builds an index record: path, URL, title, description, date, section, tags, and image. It uses JSON-LD (`Article`, `NewsArticle`, `BlogPosting`) first and Open Graph and `article:*` meta tags second. `index` adds facts of your own, which land in `fields[pluginId]`.

`generate` gets the whole index and writes files. It also gets `changed`: `{ all, paths }`. A full build sets `all` to true and lists every page. A build that only touched some pages will pass the narrower set. Write `generate` so that it is correct when `all` is true, and use `changed` only to skip work.

```ts
generate({ index, changed }) {
  return index.pages
    .filter((page) => page.section === "news")
    .map((page) => ({ path: `news-index/${page.path}`, body: `<a href="${page.url}">${page.title}</a>` }));
}
```

Two plugins that generate the same path fail the build. A generated path cannot be under `_inc/`, `_templates/`, or `.flagstage/`, and cannot be a path the site already has. Generated HTML goes through include stitching and then through every plugin's `transform`.

### `transform`

`transform(html, page, ctx)` returns the page's HTML for the output. The source in the editor keeps the original. `transform` does not see other pages. Use `generate` for anything that needs the index. `ctx.readFile(path)` reads a source file as text, such as a map the import wrote, or returns null.

### `publish`

`publish(ctx)` runs on the server each time a snapshot goes live (a publish, a rollback, a scheduled publish). It is for pushing something to another service. It gets the plugin's settings, `readFile(path)` for any file of the snapshot that went live, `secret(name)`, `fetch`, `log(line)`, and `state`: whatever the hook returned as `state` last time.

```ts
async publish({ readFile, secret, state, fetch }) {
  const bytes = await readFile("_flagstage/feed.json");
  const sent = (state as { sent?: string } | undefined)?.sent;
  // ... push what changed since `sent` ...
  return { state: { sent: "2026-01-01" }, summary: "Sent 3 items." };
}
```

- Return `{ summary }` for a line the plugin's page shows under Last publish. Return `{ error }`, or throw, to mark the run as failed. `state` is kept either way, so a run that failed half way can continue.
- A failure does not undo the publish. The next publish runs the hook again, and it should work from `state` so that it sends only what is still missing.
- Secret values the hook read are removed from the summary, the error, and the log.
- The hook runs while the site's sync lock is held, so publishes of one site do not overlap. Give each request a timeout.

## Settings and the admin page

The Plugins page is built from the registry. Each plugin has a card with an On or Off badge and a Turn on button. A plugin that has settings gets a page at `/plugins/{id}` with a form drawn from its zod schema:

| Schema                       | Field              |
| ---------------------------- | ------------------ |
| `z.string()`                 | Text               |
| `z.number()`                 | Number             |
| `z.boolean()`                | Checkbox           |
| `z.enum([...])`              | Select             |
| `z.array(z.string())`        | One entry per line |
| An object, or any other type | JSON               |

`.describe("...")` becomes the help text under the field. Defaults, `.optional()`, and refinements are understood. Saving checks the values with the schema and shows its message when they are wrong.

A change is a new draft of the site, like any other edit. It goes live with Go live, and it can be undone like an edit.

A plugin with its own admin pages sets `adminPage`:

```ts
adminPage: {
  description: "Submissions from forms on this site.",
  tabs: [{ id: "submissions", label: "Submissions", view: "forms-submissions" }],
  read: "form.read",
  manage: "form.manage"
}
```

`read` and `manage` are permission names from `can()`. They default to `site.read` and `site.edit`. A plugin with a page of its own adds a route under `apps/web/app/.../plugins/{id}`. A static route wins over the generated page. Forms does this today.

## Per-site config

Per-site enable and settings live in the site's source, in `.flagstage/plugins.json`:

```json
{
  "version": 1,
  "plugins": {
    "forms": { "enabled": true, "settings": {}, "source": "import" },
    "banner": { "enabled": true, "settings": { "text": "Open late" }, "source": "manual" }
  }
}
```

- A plugin with no entry takes its `defaultEnabled`.
- An entry for a plugin that is not registered in this process is ignored and kept.
- Settings of a plugin that is off are not checked. Settings of one that is on must pass its schema, or the build fails with `bad-plugins` and the file name.
- `source` says who set the entry. `import` is a discovery run. `manual` is the admin page or the editor. A re-import leaves `manual` entries alone.

The file is in a snapshot, so it is versioned, previewed, published, and rolled back with the site. It is not published to visitors, and it must not hold a secret.

## Secrets

A key that must stay on the server, such as an admin API key, is a secret. Declare it:

```ts
secrets: {
  admin_key: {
    description: "Server-side admin key for the search provider.";
  }
}
```

- The site owner enters each secret on the plugin's page. It is stored encrypted for that site, with AES-256-GCM, bound to the site, plugin, and name. Each site has its own.
- The page shows only Set or Not set. A value is never shown again and never sent to a browser.
- Build hooks, client modules, and the page get no secret. Only a plugin's [routes](#routes) and its [`publish` hook](#publish) can read one.
- A key meant to be public, such as a search-only key, is an ordinary setting.
- The key is `PLUGIN_SECRETS_KEY` (32 bytes, base64). Without it, a key is derived from `BETTER_AUTH_SECRET`, so rotating that secret makes stored plugin secrets unreadable until they are entered again.

A search provider is a good fit for this shape: app id, index names, record mapping, and a search-only key are settings, the admin key is a secret, and the provider is a setting that picks how records are pushed. Core would carry an Algolia provider as a generic plugin. Nothing about it belongs in a site repo.

## Routes

A plugin can serve routes from the app. They sit at `{appOrigin}/p/{siteId}/{pluginId}/{path}`, because a published site is static files and cannot run code. The `routeUrl(site, pluginId, path)` helper builds the URL for a client module.

A route is a proxy or a handler.

```ts
routes: () => [
  {
    kind: "proxy",
    id: "scores",
    path: "scores/:event",
    upstream: "https://api.partner.example/v1/scores/{event}",
    query: ["day"],
    headers: {
      Origin: "https://www.example.com",
      "x-api-key": { secret: "admin_key" }
    },
    cacheSeconds: 60
  },
  {
    kind: "handler",
    id: "vote",
    path: "vote",
    methods: ["POST"],
    async handle(request, _params, ctx) {
      const key = await ctx.secret("admin_key");
      return new Response(JSON.stringify({ ok: Boolean(key) }));
    }
  }
];
```

A proxy is for an API that only answers one origin, or that needs a key. The server sends the headers, so the browser never sees the key and the API sees the origin it expects.

- The upstream host is fixed in the plugin. A path parameter fills `{name}` in the upstream path, URL-encoded, and cannot change the host. `https` is required, except for `localhost`.
- Only the query parameters in `query` are forwarded. The visitor's cookies and headers are not.
- A redirect from the upstream is an error. A response over 1 MB, a timeout, or an upstream failure is a 502. A required secret that is not set is a 503, and the upstream is not called.
- `cacheSeconds` sets a public cache header for a successful answer. An error is `no-store`.
- A route answers only for a site where the plugin is on in the live snapshot, so turning it on takes a Go live.
- The browser may call a route from the site's own hostnames. Each address gets a token bucket.

`runPluginRoute` runs a route without a web framework, which is how the unit tests use it.

## Browser modules and consent

`client` returns modules for the browser. Every site that has one gets a single loader at `/_flagstage/islands.js`, injected into every page. A module waits until the visitor has granted its consent category.

```ts
client: ({ settings }) => [
  {
    id: "chat",
    source: "export default function (config) { /* start the widget */ }",
    consent: "functional",
    when: "idle",
    config: { appId: settings.appId }
  }
],
consentDefaults: () => ({ functional: true })
```

- `consent` is `necessary`, `functional`, `analytics`, or `marketing`. `necessary` always runs. The others run after a grant.
- `when` is `load` (default), `idle`, or `visible` with a `selector`.
- Give `source`, or give `entry`, the absolute path of a module file. An entry is bundled with its imports into one file when `esbuild` is installed in the host, and copied as it is when it has no imports. A module with imports and no `esbuild` fails the build with a clear message, so bundle it before you ship the plugin.
- Files are written under `/_flagstage/m/{pluginId}/` with a content hash in the name, so a changed module has a new URL.
- The default export is called with `config` and `{ consent }`.
- A consent banner, or a third-party consent tool, calls `flagstage.consent.set({ analytics: true })`. The choice is kept in `localStorage` under `flagstage:consent`. `flagstage.consent.get()` returns the current state. A refusal beats a default.
- `consentDefaults` names categories that are on before a choice. A category is on by default only if every plugin that names it says so.
- `hosts` is a list of rules, such as `[{ in: ["www.example.com"], out: ["staging.example.com"] }]`. The loader runs the module only on a host that passes every rule: it matches `in` when `in` is given, and matches nothing in `out`. `*` stands for any run of characters. The build cannot know the visitor's host, so the rule goes in the manifest and the browser checks it before it fetches the module.
- `scoped: true` makes a module run only on pages that list it. A page lists the modules it is for in `<meta name="flagstage:scope" content="plugin/module plugin/other">`, which the plugin's `transform` writes. The build can then leave a module off the pages that are not its own, and the loader does not fetch it there. A page may have several of these meta tags, as when two plugins each write one. The loader reads all of them and combines their lists.

## Edge rules

`edge` returns rules for the host:

```ts
edge: () => [
  { kind: "redirect", from: "/old-news", to: "/news", status: 301 },
  { kind: "rewrite", from: "/shop", to: "/store/index.html" },
  { kind: "origin", path: "/app/*", origin: "https://app.example.com" },
  {
    kind: "query-rewrite",
    path: "/stories",
    param: "offset",
    mode: "offset",
    size: 12,
    to: "/stories/page/{n}/"
  }
];
```

A `query-rewrite` serves a numbered file for a query-string URL and leaves the visitor's URL alone. `?offset=24` with a size of 12 is page 3. Page one is the path itself.

A `redirect` or `gone` rule can use patterns. `*` matches any run of characters, slashes included, and each one is `$1`, `$2`, and so on in `to`: `/old/*` to `/new/$1` sends `/old/a/b` to `/new/a/b`. A `$1` can fill in the path of a target on another site, never its host: a request whose capture would change the host does not match. A `?name=value` suffix on `from` also requires that query parameter, so `/?p=42` can be a redirect. `keepQuery` carries the visitor's query string to the target. The first rule that matches wins, so put exact rules before patterns. A `gone` rule answers 410. `response-header` adds a header to every response except on the hosts in `unlessHosts`, which is how a site sends `X-Robots-Tag: noindex` from every host that is not the live one. `edgeHeaders(rules, host)` reads those.

A host that serves the site answers a path with no file with the site's `404.html` and a 404 status, and a `gone` path with `410.html` and a 410. The app's preview routes and `pnpm dev:sites` do. The Redirects plugin builds both pages when the site has none.

An `origin` rule passes a path to another origin and returns that origin's response as it is. `path` is an exact path (`/app`) or a prefix (`/app/*`) with at least one segment, and `origin` is `https://host` with an optional port. `http` is accepted for `localhost`, so a route can be tried on a development machine. An origin rule wins over every other rule, and the first one that matches is used. `resolveOrigin(rules, pathname)` finds it. A static preview has nothing to pass the request to, so `resolveEdge` ignores origin rules.

The build writes the rules to `/_flagstage/edge.json`. `resolveEdge(rules, pathname, query)` applies the rest. The app's preview and live-preview routes do, and so does `pnpm dev:sites`, which also proxies origin routes. On AWS, publish compiles the file into the CloudFront key value store after a site goes live, and the viewer-request function applies it. See [Plugin edge rules and origin routes](self-hosting/aws.md#plugin-edge-rules-and-origin-routes).

## Editor tools and skills

`agentTools` adds tools to the editor for a site that has the plugin on. Names are prefixed with the plugin id.

```ts
agentTools: () => [
  {
    name: "set_text",
    description: "Change the banner text.",
    input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    run({ input, setSettings, settings }) {
      setSettings({ ...settings, text: (input as { text: string }).text });
      return { body: { ok: true } };
    }
  }
];
```

A tool reads and writes site files with `read`, `write`, and `list`. It cannot write under `.flagstage/`. `setSettings` is the way to change the plugin's own settings: it checks them with the schema and records them as `manual`.

`skills` returns markdown the editor reads. When a plugin is turned on, each skill is written to `.flagstage/skills/plugin-{slug}/SKILL.md`, so it shows on the site's Skills page and a person can edit it. A skill file that already exists is not overwritten.

## Import discovery

Importers do not hard-code what a plugin looks like. Each plugin carries a `discover` function. An import hands its pages to the registry, and the registry asks every plugin.

```
importer.run()            pages, in one shape, with optional source data
      │
      ▼
discoverPlugins()         every plugin's discover(page, ctx), on every page or a sample
      │
      ▼
resolve claims            drop low confidence, settle overlaps by priority, then confidence
      │
      ▼
importHints()             per plugin: the accepted claims become settings
      │
      ▼
.flagstage/plugins.json   per-site config
.flagstage/discovery.json what was found, what ran, what was left out
pages                     claimed regions replaced with what the plugin asked for
```

This runs in `runImport` for every source. An importer has nothing to do except return pages. Anything a plugin registers, including a plugin from a consuming site, takes part.

### The page shape

```ts
type DiscoverPage = {
  path: string; // "news/story/index.html"
  url?: string; // where it came from
  html: string; // rendered HTML
  source?: { kind: string; data: unknown }; // optional structured data
};
```

An importer that has more than HTML sets `source` on the `CapturedFile`. The WordPress importer sets `{ kind: "wordpress.post", data: { id, type, link } }`. The Contentful importer sets `{ kind: "contentful.entry", data: { sys: { id, contentType }, fields } }`. The public crawl has only HTML and sets nothing. `ctx.importer` is the importer id, so a plugin can tell sources apart.

### Write `discover`

`discover(page, ctx)` returns nothing, one claim, or a list.

```ts
type DiscoverClaim = {
  confidence: number; // 0 to 1
  region?: Region | null; // what to replace; omit for the page or site
  replacement?: string; // what goes where the region was
  config?: Record<string, unknown>; // settings this finding implies
  evidence?: string; // one line for the import report
  label?: string;
};
```

A region is `{ kind: "range", start, end }`, a character range in `page.html`, or `{ kind: "entry", id, type?, field? }`, a reference to a structured entry when there is no HTML to cut. `findRanges(html, regex)` returns ranges for every match. A `replacement` needs a `range`. The plugin emits config, not logic: the replacement is a directive, and the plugin's `transform` expands it at build time.

A video plugin that takes over YouTube iframes. `discover` and `transform` must use the same directive name (this example's is `#clip`, and the built-in Embeds plugin's is `#embed`), or the line is never expanded and stays in the page as an empty comment. The built-in Embeds plugin does this and more:

```ts
registerPlugin({
  id: "clips",
  label: "Clips",
  settings: z.object({ providers: z.array(z.string()).default([]) }),
  hooks: {
    discover(page) {
      return findRanges(
        page.html,
        /<iframe[^>]*src="https:\/\/www\.youtube\.com\/embed\/([\w-]+)"[^>]*><\/iframe>/g
      ).map(({ region, match }) => ({
        confidence: 0.9,
        region,
        label: "youtube",
        replacement: `<!--#clip provider="youtube" id="${match[1]}" -->`,
        config: { providers: ["youtube"] },
        evidence: `YouTube video ${match[1]} on ${page.path}.`
      }));
    },
    transform: (html) =>
      html.replace(/<!--#clip provider="youtube" id="([\w-]+)" -->/g, youtubeFacade)
  }
});
```

### The same plugin on every source

A public crawl gives HTML. The plugin above finds the iframes and rewrites them.

A WordPress import gives HTML and the post. A plugin that also wants the post type reads it:

```ts
discover(page, ctx) {
  if (ctx.importer !== "wordpress" || page.source?.kind !== "wordpress.post") return null;
  const post = page.source.data as { type?: string };
  return post.type === "events"
    ? { confidence: 0.8, config: { postType: "events" }, evidence: "An events post." }
    : null;
}
```

A Contentful importer builds pages from entries. It sets `source` on each page, and a plugin claims an entry field with no HTML to cut:

```ts
discover(page) {
  if (page.source?.kind !== "contentful.entry") return null;
  const entry = page.source.data as { sys: { id: string; contentType: string }; fields: Record<string, unknown> };
  if (!Array.isArray(entry.fields.gallery)) return null;
  return {
    confidence: 0.9,
    region: { kind: "entry", id: entry.sys.id, type: entry.sys.contentType, field: "gallery" },
    config: { fields: ["gallery"] }
  };
}
```

An importer that renders a field itself can write the plugin's directive into the HTML it produces and let the plugin claim the range, exactly as in the crawl case.

The real Contentful importer (`packages/importer/src/contentful`) sets `source` on every page it renders and leaves markers for features it does not build. A page's `source` is `{ kind: "contentful.entry", data: { sys: { id, contentType }, fields } }`.

To hand a content area to a plugin, an importer does three things: return pages in the shared shape, set `source` when it has structured data, and call nothing else. `packages/importer/src/plugin-wiring.test.ts` runs a WordPress import, a public crawl, and the Contentful importer on its fixture space through the same plugins.

### Areas an importer leaves

An importer that meets a player, a form, or a list of links it does not implement leaves an empty element in the page and names it with `data-flagstage-area` (an id), `data-flagstage-kind`, and `data-flagstage-config` (JSON). `findAreas(html, kinds?)` returns each one with its kind, config, and `range` region, so `discover` claims it like any other range:

```ts
discover(page) {
  return findAreas(page.html, ["video"]).map((area) => ({
    confidence: 0.9,
    region: area.region,
    replacement: `<!--#clip provider="${area.config.provider}" id="${area.config.id}" -->`,
    config: { providers: [String(area.config.provider)] }
  }));
}
```

The kinds are a contract between an importer and the plugins. The Contentful importer uses `video`, `embed`, `consent-script`, `form`, `promo`, and `related`. An entry-level `video` area carries `provider` and `id`; for a config-free video marker found while deriving a template, Embeds uses the page's structured source only when it contains one supported provider and ID. Embeds takes those resolved `video` areas, Forms takes `form`, and Pagination takes `related`, `listing`, and `pagination`.

A marker that no accepted claim overlaps is not lost. `runImport` adds a row for it to the import's fidelity report, so the report names what no plugin took. A claim that does not replace the region leaves the marker in the page.

### Conflicts

Claims are settled per page. A claim below the minimum confidence (0.5 by default), or with a bad shape, is dropped. Where two regions overlap, one claim wins:

1. The plugin with the higher `priority`.
2. The higher `confidence`.
3. The plugin id, alphabetically, so the result does not depend on registration order.

Claims for different regions, a claim with no region, and entry claims on different fields all stand. Entry claims conflict when they name the same entry and the same field, or one names no field. A claim that loses is in `discovery.json` under `rejected`, with the reason.

### Sampling

Discovery runs on every page of a small site. Past 2,000 pages it scans a spread sample of 500 first, and always includes the home page. A plugin that found something with a `replacement` is then run on every remaining page, so a page outside the sample does not keep the old markup. A plugin that only emits config is not run on the rest.

Set it per import in `import_run.options`: `{ "discovery": { "sample": 200 } }` for a fixed sample, `"all"` for every page, and `minConfidence` for the floor. Programmatic callers pass `sampling` and `minConfidence` to `discoverPlugins`.

### `importHints`

By default the accepted claims' `config` are merged, highest confidence first, and the plugin is turned on. A plugin that needs more defines `importHints(claims, ctx)`, which can read every page with `ctx.readPage(path)` and see `ctx.paths`. `ctx.existing` is the plugin's settings from before the import, when the site had an entry, so a plugin can add to what is there instead of replacing it, and `ctx.existingSource` says whether an earlier import or a person set it. It returns `{ enabled?, settings?, merge?, note? }`, or null to decline. `merge: true` says the settings only add to `ctx.existing`, so they may be applied to an entry a person set (see [Re-imports](#re-imports)). A declined plugin's claims, and their replacements, are dropped. Settings that fail the plugin's schema drop the plugin the same way, and `discovery.json` says so.

### Re-imports

Discovery reads the registry as it is when it runs. A plugin added after the first import finds its content on the next run, and `rediscoverFiles(files, { importer })` runs discovery on a stored snapshot's source with no new crawl. `discovery.json` records which plugins ran and their versions, so the report names the plugins that are new or have a new `version`, in `learned`.

A `runImport` call takes `existingPlugins`, the site's current config. An entry whose `source` is `manual` is not changed, though its claims still replace regions. The one exception is a plugin whose `importHints` returns `merge: true`: its settings, built on `ctx.existing`, are applied to the entry, which keeps its `source` and `enabled`. An entry from an earlier import is refreshed. An entry for a plugin that found nothing is left as it was.

## Plugins that ship with Core

| Id              | Label         | What it does                                                                                                 |
| --------------- | ------------- | ------------------------------------------------------------------------------------------------------------ |
| `forms`         | Forms         | Submissions and notification emails for the site's forms                                                     |
| `pagination`    | Pagination    | Dated pages as paged lists, in four modes, at path or query-string addresses                                 |
| `embeds`        | Embeds        | Videos and audio from oEmbed services, resolved at publish, that become a player when a visitor presses play |
| `tags`          | Tags          | Marketing and tracking tags, gated and ordered by consent category                                           |
| `search`        | Search        | A search box over an index built at publish, native or in Algolia                                            |
| `images`        | Images        | Responsive `srcset`, width and height, lazy loading, and image rehosting                                     |
| `feeds`         | Feeds         | Per-type JSON feeds for an outside front end                                                                 |
| `seo`           | SEO           | Titles, descriptions, share tags, canonical links, JSON-LD, sitemaps, robots.txt, noindex on other hosts     |
| `redirects`     | Redirects     | Per-site exact and wildcard redirects, gone pages, custom 404 and 410 pages, a 301 when a page moves         |
| `origin-routes` | Origin routes | Selected paths, such as `/app/*`, that stay on an existing app origin                                        |

They are the reference for the contract. Each is one file under `packages/plugins/src/builtin/`.

### Forms

Forms was the hard-coded card on the Plugins page. It is the first plugin on the framework: on by default, with its own admin tabs (`forms-submissions` and `forms-settings`), `form.read` and `form.manage` permissions, a skill, and a `discover` that notes which pages have forms posting to the site endpoint. Submissions and notification emails are Postgres rows, so they keep their own pages. A forms connector, such as a webhook or a CRM, follows the same pattern: register a plugin, discover the markup it handles, and add a tab.

### Pagination

Pagination builds lists of dated pages: a News list, a list per section, a list per tag. It replaces the pager and the listing file that the importer used to write. An import sets it up from the lists it measured on the crawled site, so the page sizes and addresses stay as they were.

| Setting     | Values                                   | Meaning                                                                       |
| ----------- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| `mode`      | numbered, prev-next, load-more, infinite | How visitors move                                                             |
| `pageSize`  | 1 to 200, default 24                     | Items per page, and per list with `groups[].pageSize`                         |
| `order`     | newest-first, oldest-first               | Order of the items                                                            |
| `numbering` | fresh, stable                            | fresh: page 1 is the newest. stable: page 1 is the oldest and keeps its items |
| `urlScheme` | path, offset, page                       | `/news/page/2/`, `/news?offset=24`, or `/news?page=2`                         |
| `canonical` | self, base                               | Which address a page names as canonical                                       |
| `origin`    | `https://www.example.com`                | Makes canonical and prev/next links absolute                                  |
| `template`  | `_templates/listing.html`                | The list page template                                                        |
| `groups`    | list of `{ id, title, match, base }`     | `match` is all, section, or tag. A section or tag base holds its token        |

- Page files are always `{base}/index.html` and `{base}/page/{n}/index.html`. With `offset` or `page`, a `query-rewrite` edge rule maps the query string to those files, and the pager links use the query-string address.
- With stable numbering, the list's own address shows the newest full page, and the landing is not a numbered page. Stable numbering needs the `path` scheme.
- Every page gets a canonical link and `rel=prev` and `rel=next`.
- Load more and infinite scroll write `{base}/page/{n}/fragment.html` files and one small client module. The link to the next page works with no script, and the script appends the next fragment.
- The template uses the listing syntax: `<!--#listing item -->` repeats an item, and `<!--#listing pager -->` is where the pager goes. A template with `prev` and `next` blocks and no pager marker keeps those blocks. `prev` is the page numbered one less, which is the newer page with fresh numbering and the older page with stable numbering.
- Pages with no date are left out. A site that has `.flagstage/listings.json` is served by the older engine, and Pagination stands down.

Discovery turns Pagination on when a site has two or more dated pages. It reads crawled pagers for the mode and address style. With at least two distinct `?offset=` boundaries, it infers page size from their common interval; one offset alone does not provide enough evidence to guess.

With no pager to read it starts a News list at `/news`. It adds a section list only when at least two dated pages name a section, and a tag list only when at least two have tags. They are ordinary entries in `groups`, so a site turns one off by removing it.

When the importer measures a site's own list pages (see [Listings](importers.md#listings)), it hands them to the plugin with `measuredListSettings(lists)`. The plugin turns them into `pageSize`, `numbering`, `urlScheme`, and one `groups` entry per list, so the importer knows nothing of the plugin's schema. Newest-first lists get fresh numbering and oldest-first lists get stable numbering, so a crawled page number is the same page here, and a crawled `?page=` or `?offset=` address is still served.

### Embeds

Embeds puts videos, audio, and other media from outside services on a page, and loads nothing from them until a visitor presses play. The lookups, the player rules, and the facade are core code. The Embeds plugin is the site's switch and settings for them, and an import turns it on when it finds an embed.

Write `<!--#embed url="https://www.youtube.com/watch?v=VIDEO_ID" title="Venue tour" -->` where the media goes, using the address of the media's own page. `title` is optional. Without one, the title from the service's answer is used. A title that only names the service's player, such as an iframe's "YouTube video player", counts as none. The older `provider="youtube" id="..."` form (YouTube and Vimeo) is still read.

- **Any service that supports oEmbed.** Core has entries for YouTube, Vimeo, Spotify, SoundCloud, Dailymotion, and Loom. For any other address, publish reads the page's `<link rel="alternate" type="application/json+oembed">` and asks that endpoint. No provider-specific code is needed.
- **Resolved at publish, never by a visitor.** Publish asks the service about each address once and keeps the answer for the site for 30 days, so a later publish, and a page that is not rebuilt, ask nothing. A published page makes no oEmbed request. At most 200 requests to services are made per publish, four at a time, each with an 8 second limit. Every request counts: the oEmbed lookup, the page read to find an endpoint, the endpoint request, and each thumbnail download. An embed past the limit keeps a link, and the next publish built from that snapshot finishes it even when its page has not changed. The pages that still hold a link are kept with each snapshot, so a draft that is thrown away or a rollback does not lose them. A service that is down never fails a publish: a refreshed answer that cannot be fetched keeps the old one.
- **Requests are guarded.** Every request, including each redirect, goes through core's public fetch, the same one the importer uses. It refuses loopback, private, link-local, and tunnel or translation addresses, and connects to the address it checked, so a page cannot make the server reach the app's own network. An oEmbed answer is limited to 1 MB and a thumbnail to 2 MB. A page from a service with no entry, which is read only to find its oEmbed link, is cut at 1 MB instead of refused.
- **The service's markup is never used.** From the answer, publish takes the title, the thumbnail, and the player address of the first iframe, and only when that address is `https`, has no login or port, and is on a host the service is known to serve players from (for a service found by discovery, the page's host or its oEmbed endpoint's host). Scripts and other markup are dropped. A service whose answer has no usable player gets a link card instead.
- **Privacy by default.** `privacy` (on) uses `youtube-nocookie.com` for YouTube and adds `dnt=1` for Vimeo. The thumbnail is copied into the site at `assets/embed/`, so the page does not contact the service to show it.
- **Click to load.** With `facade` on (the default) the page holds a link with the thumbnail, title, and service name, and no frame. After the visitor has granted the plugin's consent category (`functional` by default, or `marketing`), a play button replaces the link, and pressing it swaps in the player with `autoplay`. Without script the link still works. Turning `facade` off puts the player on the page after consent without waiting for a click.
- **A link card when it cannot be resolved.** The page keeps a link with the title. The build also writes that link first, so a preview shows it before publish has looked anything up. Publish tries an address that did not answer again, with no edit to the page, once a day has passed since it was asked about. Editing the page or changing an Embeds setting also tries again.
- **Which services.** `providers` is empty by default, which allows any service. List service ids (`youtube`, `vimeo`, `spotify`, `soundcloud`, `dailymotion`, `loom`) or hosts to limit the site to them. An address the site did not allow stays a plain link. Imports and discovery follow the same list: a service the list leaves out is left as the iframe it was.
- **Imports.** The importer's embed step turns iframes from the services in the registry into `#embed` lines on every page, for a site whose Embeds plugin is on. That includes a SoundCloud share dialog player, which names its track by an `api.soundcloud.com` address. Visitors are linked to the service's player for such a track, since the API address is not a page. A private track, whose address carries a `secret_token`, is left as the iframe it was. Other iframes, such as maps, are left alone. Discovery claims the same iframes, so a re-run on a stored snapshot finds them too.
- **Tests.** `FLAGSTAGE_OEMBED_API_BASE` makes publish ask `{base}/oembed/{service id}` instead of each known service's own endpoint, so tests can stand in for the services. It is read from the process environment only, never from a site. Add `FLAGSTAGE_ALLOW_PRIVATE_FETCH=1` for a mock on a local address.

### Tags

Tags is for the people who add tracking and marketing tags from SaaS and social platforms. Each platform is one field: a Google Tag Manager container id, a Google Analytics 4 id, a Meta pixel id, a TikTok pixel id, a LinkedIn partner id, an Amplitude API key. Other tags, such as chat widgets and popups, go in `customTags` with a script address or inline code, optional script attributes (`attrs`, such as `data-site` or `crossorigin`), and a consent category.

Every control below is off or open by default, and the settings a site had before them work as they are. A site with only platform ids builds the same pages and the same loader as it did.

- Every tag is a browser module behind the one consent loader. A tag never runs before its category is granted, except in `opt-out` mode, where the categories start on.
- Tags load in order: functional, then analytics, then marketing, then by each tag's `order`.
- An id is checked against the platform's shape before it can reach a page.
- The editor has a `set_tag` tool, so a marketer can say "add the TikTok pixel 123" in chat.

Flagstage's own analytics beacon is not routed through Tags yet.

| Platform                 | Setting             | Consent category |
| ------------------------ | ------------------- | ---------------- |
| Google Tag Manager       | `gtmContainerId`    | `marketing`      |
| Google Analytics 4       | `ga4MeasurementId`  | `analytics`      |
| Meta pixel               | `metaPixelId`       | `marketing`      |
| TikTok pixel             | `tiktokPixelId`     | `marketing`      |
| LinkedIn Insight Tag     | `linkedinPartnerId` | `marketing`      |
| Amplitude                | `amplitudeApiKey`   | `analytics`      |
| A custom tag, by default | `customTags`        | `marketing`      |

#### Consent

`consentMode` is `opt-in`, where analytics and marketing tags wait for the visitor, or `opt-out`, where they run until the visitor declines. A consent banner calls `flagstage.consent.set({ analytics: true, marketing: false })`, or a consent platform adapter does (see below). A choice already made is read before any tag starts, and a refusal beats a default.

#### Where a tag runs

Each custom tag has `conditions`, and each platform tag can have them in `platformConditions`, keyed by the tag: `gtm`, `ga4`, `meta-pixel`, `tiktok-pixel`, `linkedin-insight`, or `amplitude`. A tag with none runs on every page.

```json
{
  "customTags": [
    {
      "id": "landing-pixel",
      "src": "https://pixel.example.com/p.js",
      "conditions": {
        "include": { "paths": ["/landing/*"] },
        "exclude": { "hosts": ["staging.example.com"] }
      }
    }
  ],
  "platformConditions": { "meta-pixel": { "include": { "pageTypes": ["home"] } } }
}
```

`include` and `exclude` each have four lists. A tag runs on a page that matches every list in `include` that has entries, where matching any one entry of a list is enough, and that matches no entry of any list in `exclude`.

| List          | Matches                                                                                              | Decided |
| ------------- | ---------------------------------------------------------------------------------------------------- | ------- |
| `paths`       | The page's path. It starts with `/`, and `*` stands for any run of characters, slashes included      | Build   |
| `pageTypes`   | `home` is the front page. `article` is a page with a date or a section. `page` is any other          | Build   |
| `collections` | The page's section, without regard to case                                                           | Build   |
| `hosts`       | The visitor's host name. `*` stands for any run of characters, so `*.example.com` is every subdomain | Browser |

A path ignores `index.html` and `.html`, so `/pricing`, `/pricing/`, and `/pricing.html` are one page, and `/blog/` is `/blog`. Query strings are not part of a path.

The build decides path, type, and collection while it writes each page. A tag that has such a condition is `scoped`: the page lists the tags it is for in a `flagstage:scope` meta tag, and the loader does not fetch the tag on any other page. A host condition goes in the loader manifest, and the browser checks it before it fetches the tag.

#### Environments

Preview traffic should not reach production analytics, so tags do not run on the host that serves the editor's previews and drafts (the host of the app's address). The `liveHosts` setting limits them further. It lists the hosts where tags run, one per line, such as `www.example.com`. When it is set, tags run on those hosts only. `www.example.com` and `example.com` are different hosts, so list both when the site answers on both. Leave it empty to run on every host except the ones above. Discovery does not set it, because the address a site was imported from is not always where it goes live.

The loader checks the host, so the same snapshot is right on every host it is served from.

#### Placement

A custom tag has a `placement`: `head` (the default), `body-open`, or `body-end`. It is where the tag's script element is added to the page once the tag may run: the end of the head, the start of the body, or the end of the body. A tag waits for its consent category and loads after the page has parsed, so a placement orders the script among the page's elements and does not make it run earlier. Platform tags are always added to the head.

The build writes three things into a page, and the plugin uses the parser-aware head helper for each: the Google Consent Mode script goes first in the head, the `flagstage:scope` meta tag goes at the end of the head, and the `noscript` fallbacks go at the start of the body. The loader is added after all of them. A page with no head or no body gets the insertion in the document, once.

#### Google Consent Mode

`googleConsentMode` turns on Google Consent Mode v2. It is off by default. Turn it on for a site that serves visitors in the EEA, the UK, or Switzerland and uses Google Ads or Analytics.

The build writes a small inline script first in the head of every page. It runs before any script after it, and the loader (which starts the Google tags) is deferred, so the defaults are set before any Google tag runs. It sends `gtag('consent', 'default', …)` with every signal denied, or granted in `opt-out` mode, then `gtag('consent', 'update', …)` straight away if the visitor chose on an earlier visit, and again each time the choice changes. A grant sends its update before the tag it starts.

| Consent Mode signal                                | Flagstage category |
| -------------------------------------------------- | ------------------ |
| `analytics_storage`                                | `analytics`        |
| `ad_storage`, `ad_user_data`, `ad_personalization` | `marketing`        |

The script is first in the head, so every script the page has in its head runs after it, and every tag the loader starts. A page with no `<head>` tag gets it where the loader goes, so a script that page runs earlier is not covered.

#### Consent platforms

`consentPlatform` names the consent platform whose banner the site uses. Its adapter reads the visitor's choice, maps the platform's categories to Flagstage's, and calls `flagstage.consent.set()`: once when it starts, when the platform already has a choice, and again each time the visitor changes it. The adapter runs first, ahead of every tag, on every host. The platform's own script stays in the page, as the platform asks. It is not a tag, and Tags leaves it alone.

| `consentPlatform` | Platform   | `functional`  | `analytics`          | `marketing`             |
| ----------------- | ---------- | ------------- | -------------------- | ----------------------- |
| `onetrust`        | OneTrust   | `C0003`       | `C0002`              | `C0004`                 |
| `cookiebot`       | Cookiebot  | `preferences` | `statistics`         | `marketing`             |
| `cookieyes`       | CookieYes  | `functional`  | `analytics`          | `advertisement`         |
| `tcf`             | IAB TCF v2 | purpose 1     | purposes 1, 7, and 8 | purposes 1, 2, 3, and 4 |

- OneTrust: reads `OnetrustActiveGroups` and the `OneTrustGroupsUpdated` event. Group `C0005` (social media) is not mapped.
- Cookiebot: reads `Cookiebot.consent` and the `CookiebotOnConsentReady`, `CookiebotOnAccept`, and `CookiebotOnDecline` events.
- CookieYes: reads `getCkyConsent().categories` and the `cookieyes_banner_load` and `cookieyes_consent_update` events. Its `performance` category is not mapped.
- `tcf` works with any platform that serves `__tcfapi`. It listens with `addEventListener`, acts on `tcloaded` and `useractioncomplete`, waits up to ten seconds for `__tcfapi` to appear, and does nothing for a visitor GDPR does not cover (`gdprApplies` is not true), so the site's `consentMode` decides for them. A category is granted only when every purpose in its row has consent.
- Use one platform. If a site has its own banner, leave `consentPlatform` empty and call `flagstage.consent.set()` yourself.
- The adapter says nothing while the platform is absent, so a site where the platform fails to load keeps its `consentMode` defaults. In `opt-in` mode no tag runs. In `opt-out` mode the tags run until the platform answers.

A consent platform the built-ins do not cover gets an adapter of its own. An adapter is a browser function body:

```ts
import { registerConsentAdapter } from "@flagstage/plugins";

registerConsentAdapter({
  id: "acme-consent",
  label: "Acme Consent",
  source: `
    var read = function () {
      var choice = win.AcmeConsent && win.AcmeConsent.categories;
      if (!choice) return;
      consent.set({
        functional: choice.includes("prefs"),
        analytics: choice.includes("stats"),
        marketing: choice.includes("ads")
      });
    };
    read();
    win.addEventListener("acme-consent-change", read);
  `
});
```

- `source` is the body of `function (win, consent) { … }`. `win` is the page's `window`. `consent` is `flagstage.consent`.
- Call `consent.set({ functional, analytics, marketing })` with booleans whenever the choice is known or changes. Leave `necessary` out, since it is always on.
- The platform's script may load before or after the adapter runs, so read its state when the adapter starts and again on each event it sends. Do nothing, and never throw, while the platform is not there.
- Register it in every process that builds the site, as with `registerPlugin`, then set `consentPlatform` to its `id`. `getConsentAdapter(id)` and `listConsentAdapters()` read the registry. `adapterModuleSource(adapter)` is the module the build writes.
- Test it like the built-ins do: run `source` with `new Function("win", "consent", source)` against a stand-in `window` and a `consent` that records its calls.

#### noscript fallbacks

Tag Manager and Meta have a `noscript` form, an iframe and an image. In `opt-out` mode the build writes it at the start of the body, on each page where the tag runs, for a tag that is set. In `opt-in` mode no fallback is written, since a visit without scripts has not agreed to anything. A browser without scripts cannot check the host, so no fallback is written while `liveHosts` or a `hosts` condition limits the tag. With neither, a visit without scripts to a preview address is counted.

#### Custom tags

The Tags page edits custom tags in a form, not JSON: a name, an id, a script address or inline code, a consent category, timing (`load` or `idle`), a placement, an order, an on switch, and the conditions. Each field is checked as it is typed, and Save waits until they are valid. Inline code is colored as you type. Script attributes found on import are kept and shown, not edited. A tag with `enabled: false` stays in the settings and builds nothing.

#### Import

- Discovery finds each platform's snippet, including the Tag Manager and Meta `noscript` images, removes it from the page, and records its id. The vendor script then loads through the plugin, after consent, and the `noscript` fallback is written again from the id.
- Discovery also finds other third-party scripts: one with an `https` address outside the source site's domain that loads `async`, `defer`, or as a module, and an inline snippet that creates a script element whose `src` is set to an address on another host. Each becomes a custom tag in the category `marketing`, in page order, with its attributes, and is removed from every page where it was. It starts off (`enabled: false`), so nothing runs until a person has reviewed it on the Tags page and turned it on. An inline snippet counts only for the address it assigns to the created element's `src`, and only when that address is a plain string. A snippet that merely mentions another address, builds the `src` at run time, or loads a first-party file is left alone. So are scripts in comments, JSON-LD and other data blocks, library CDNs, consent managers, scripts that load in place (later scripts may call them), and snippets that use `document.write`. The tag loads from the head after consent whether the script was in the head or the body, and `async` and `defer` are dropped because the loader sets timing. A tag a person set up is kept, and the found tags are added after it.
- A snippet that differs between pages only by a string that is the page's own address becomes one tag. The string is exactly the page's public path, or that path on the source site's own origin, and is not an object key: no query, fragment, other spelling, other page, other host, or home page. The tag's code reads the address from `window.location` (`origin` plus the path for a full address, the path alone for a path), reading `/x`, `/x/`, and `/x/index.html` as one page, and its `include.paths` conditions list the pages where the snippet was found, so it is scoped to them. It needs the same snippet on at least two pages. Anything else that differs, such as a slug or id, a query, or an attribute, keeps one tag per page.
- A third-party script that loads in place, or a loader snippet whose script address cannot be read, stays in the page and runs before consent. The import lists each one in its fidelity report (`sync-script`), so a person can review it, and add it as a tag if it tracks visitors.

### Search

Search adds a box and a results list to a site. Write `<!--#search -->` where the box goes, or let an import do it: a search form that posts to the imported site is replaced with that line, and the form's placeholder text carries over. Results appear under the box, with no page reload. A visitor who submits the form without script lands on the same page with `?q=`, and the box searches for it when script runs.

| Setting            | Values                  | Meaning                                                            |
| ------------------ | ----------------------- | ------------------------------------------------------------------ |
| `provider`         | native, algolia         | Where the index lives                                              |
| `placeholder`      | text                    | Text in the empty box                                              |
| `maxResults`       | 1 to 50, default 10     | Most results shown                                                 |
| `textLength`       | 0 to 8000, default 1000 | Characters of each page's text in the index. 0 leaves the text out |
| `algoliaAppId`     | text                    | The application ID from the Algolia dashboard                      |
| `algoliaIndex`     | text                    | The index that holds this site's pages                             |
| `algoliaSearchKey` | text                    | A search-only API key. Browsers receive it                         |
| `recordMapping`    | JSON, attribute to fact | Which page fact fills each Algolia attribute                       |
| `dryRun`           | on or off               | Log the records a publish would send, and send nothing             |
| `algoliaEndpoint`  | origin or empty         | An Algolia-compatible origin approved by the server operator       |

The index has one record per public page: its address, title, description, section, tags, date, image, and the readable text of its `main` area (or its body, minus navigation, header, footer, and scripts). A page with `<meta name="robots" content="noindex">` and a `404.html` are left out. Pages a plugin generates, such as list pages, are not indexed.

The server sends the admin key only to the configured app's exact HTTPS Algolia origins: `{appId}.algolia.net`, `{appId}-dsn.algolia.net`, and `{appId}-N.algolianet.com`. An operator can add trusted Algolia-compatible origins with `FLAGSTAGE_ALGOLIA_ENDPOINTS`, as a comma-separated list. It is empty by default. A site cannot save or publish another origin.

**Native.** The build writes `/_flagstage/search/index.json`, and the browser module scores titles, tags, sections, descriptions, and text. It needs no account and fits a site of a few thousand pages: the file holds every page's text, so lower `textLength` as the site grows, or use Algolia.

**Algolia.** The build writes `/_flagstage/search/records.json` instead. These are public page facts, the same as the pages. When the site goes live, the plugin's `publish` hook compares those records with what the last successful push left in the index and sends only the difference: new and changed pages are upserted, and pages that are gone, unpublished, or `noindex` are deleted. Progress is kept after each batch of 500, so a failed publish continues where it stopped, and the plugin's page shows the outcome under Last publish. The first push sends every record and removes nothing that Algolia holds from an earlier source, so start from an index this site owns.

**Configure an Algolia connection** in the site's Plugins page, under Search. Nothing about the connection lives in code or in a site repository, and each site has its own.

1. Turn Search on and set Provider to Algolia.
2. Enter the app ID, the index name, and a search-only API key. These are ordinary settings, and they are part of the site's draft. The search-only key is sent to every visitor's browser, so give it only the `search` ACL, ideally restricted to the index.
3. Under Server-side keys, enter the admin key (or a key with `addObject` and `deleteObject` on the index). It is stored encrypted for this site, shown only as Set or Not set, read only by the `publish` hook on the server, and never in a build, a page, a response to a browser, or a log. An error from Algolia is shown with the key removed.
4. Optionally turn on Dry run, save, and go live. Last publish says how many records would be sent, and the server log lists them. Turn Dry run off, save, and go live to send them.
5. Change `recordMapping` to rename attributes. The box shows the attributes named `title`, `url`, and `description`, and falls back to the record's `objectID`, which is the page's address.

The box asks Algolia only when a visitor submits a query, so a site that uses it should name Algolia in its privacy policy.

Discovery claims a same-site search form: one with `role="search"`, a `search` address, a single `search` field, or a single text field named `q`, `s`, `search`, `query`, `keyword`, or `term`. A form that posts to another service, or has other fields (email, password, a message), is left alone. It also looks for an Algolia script or an inline `algoliasearch('APP', ...)`, `indexName`, or `initIndex` call and fills `algoliaAppId` and `algoliaIndex`, never a key. An import leaves the provider on native and Search off unless a form was replaced, so an import cannot point the site at an index it cannot yet write to. The old Algolia scripts stay in the page.

### Images

Image handling is part of Core and runs for every site: sizes, AVIF and WebP, dimensions, and lazy loading. See [Images](images.md) for what a page gets, the rewrite rules, and how publish stays incremental. The Images plugin is the site's settings for it, plus the hosts an import copies images from. Turning it off (`"enabled": false`) turns the whole pipeline off. It has no build hook of its own.

| Setting       | Meaning                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `rehostHosts` | Hosts an import copies every file from, such as a file CDN. Images, fonts, video, and audio from any host are copied without it. |
| `skipHosts`   | Hosts an import never copies from. Their media stays on the host.                                                                |
| `providers`   | Hosts that resize from a URL parameter, as `{ host, param }`. `?w=480` is `{ "host": "...", "param": "w" }`.                     |
| `resizer`     | An address with `{src}` and `{width}`, for images stored in the site. When set, publish makes no sizes of its own.               |
| `widths`      | Breakpoints for the sizes made. Default 480, 960, 1440.                                                                          |
| `sizes`       | The `sizes` attribute for a generated `srcset`.                                                                                  |
| `eager`       | Body images that load right away. The rest get `loading="lazy"` and `decoding="async"`. Default 1.                               |
| `quality`     | Quality of the copies, 1 to 100. Default 75.                                                                                     |
| `formats`     | Modern formats to make, best first. Default `["avif", "webp"]`.                                                                  |

- **Link mode.** An image on a `providers` host keeps its address and gets a `srcset` made by setting the width parameter. A host is added when discovery sees a `srcset` that differs only in a width parameter, as the Contentful importer's link mode writes.
- **Rehosting.** An import copies the media its pages load from any host, so an imported site has no hotlinked images. Media means `img`, `picture` and `source`, `video` and `audio` sources and a video's poster, `srcset` and the lazy-loading `data-src`, `data-srcset`, and `data-original`, share images and icons in the head, `url()` and `image-set()` in `style` attributes, `<style>` blocks, and stylesheets, the icon and logo of a feed, and the icons in a web app manifest. A link to another site (`<a href>`), a frame, and a script are never copied, but a link to a file that was copied for another reason, such as a lightbox link to an image a page also shows, points at the copy. A file is kept only when the server's Content-Type says it is an image, a font, video, or audio, whatever its address looks like, so a signed image link with no extension works. SVG, HTML, XML, and JavaScript are not copied onto the site's origin. An SVG, or a file the server sends as `application/octet-stream`, keeps its address, which still loads from its host, and is not listed as missing. A file goes to `assets/hosted/{id}/{name}` with an extension that matches its type, and every reference to the old address is rewritten in pages, templates, includes, feeds, and stylesheets, `srcset` entries and `data-*` attributes included. An address that does not download, or is refused, is left as it was and listed in the report's missing assets. Files with the same bytes are stored once, and a 1x1 tracking pixel is left alone.
- **Limits.** The import's asset cap applies. An image or font may be up to 32 MB, a video or audio file up to 64 MB, and all media from other hosts together up to 256 MB. Requests go through the same check as the crawl, so a private address is never fetched, and a server that does not connect within 10 seconds, answer within 300, or keep sending within 300 is given up on. The size limit is applied from the response headers, so a file over it is refused before its body is read, and the connection goes to the addresses that were checked, so a name that later resolves to another address gets nothing. When the asset step has finished or the import fails, downloads still running are cancelled.
- **When files are downloaded.** The crawl hands each page to the downloader as soon as it is captured, so an address that expires soon is fetched within moments of the page that carries it. The asset step after the crawl reuses those files and fetches only what is left. A crawl that resumes after an interruption scans the pages and stylesheets it had already captured, so their media is fetched during the crawl too.
- **The map.** `.flagstage/assets.json` has `urls` (old address to site path) and `files` (site path to hash, size, content type, and image dimensions). It is part of the snapshot, so it is versioned and rolled back with the site. Other systems can read `urls` to redirect or rewrite old links.
- **Which hosts.** Every host is copied from, except those in `skipHosts` (the Images page, or `import_run.options.assets.skipHosts` for one run) and the hosts of `providers`, which keep their images. `rehostHosts` (or `import_run.options.assets.hosts`) names hosts to copy every file from, not only media, wherever their addresses appear, including a link to a download. A host in both lists is skipped. An importer that keeps files on their host on purpose, as the Contentful importer does in link mode, tells the asset step so.

Discovery writes an Images entry for any site with an `<img>`, with the providers it learned. It runs on the page HTML, so it finds the same thing in a crawl, a WordPress import, and Contentful pages. The Contentful importer lists the files it copied in the map too.

### Feeds

Feeds publishes a feed for each page and a paged list for each content type under `_content/`, for a front end that is not Flagstage. Alerts are not part of it: they are a core feature, see [Alerts](alerts.md). It is off until a site turns it on. It has a `generate` hook and no `discover`, because nothing in a crawled page says that a site wants a headless feed. See [Headless JSON feeds](feeds.md) for the formats, the settings, and a Next.js example.

### SEO

SEO is part of Core and runs for every site. See [SEO](seo.md) for what a page gets, how an import keeps and fills tags, the settings, and how sitemaps stay valid at 50,000 pages and more. The plugin is the site's settings for it (`origin` is the site's primary domain), the import's discovery of that address, and the editor's `seo_get_page` and `seo_set_page` tools. The work itself is in `packages/plugins/src/seo/`, shared by the import step and the build, so it does not depend on a site having an entry. It is on without one, and `"enabled": false` turns it off.

- Discovery sets `origin` from the canonical links of the imported pages (the home page's, or else the origin most pages name), or from the address the site was imported from, and sets `productionHosts` to that host.
- The build hooks are `index` (each page's robots, canonical, and JSON-LD types), `transform` (the head tags), `generate` (`sitemap.xml`, `news-sitemap.xml`, and `robots.txt`), and `edge` (the noindex header).
- Settings an earlier SEO entry held keep their meaning. `groupBy` now defaults to `auto`, so a site gets one `sitemap.xml` until it passes the protocol's limit.

### Redirects

Redirects are part of the Domains page, under its Redirects tab, and are not listed with the other plugins. The plugin that builds them is still a built-in one. It holds a site's rules in its own settings, so they travel with the site's snapshot and no site shares a limit with another. A site that had Redirects on keeps its rules where they were, so nothing is migrated. A site that had switched Redirects off sees a notice with a Turn on button. The Domains page edits the settings with a form of its own, and the old plugin address, `/plugins/redirects`, goes to the tab. Changing redirects takes the `site.domains` permission, which a site owner and an account admin have, so an editor cannot change them in the page. `rules` takes one rule per line: the old path, the new path, and an optional status. `/old/* /new/$1`, `/tmp /here 302`, and `/removed 410` are rules. A line can also be a CSV row, so a pasted spreadsheet works. Settings that do not parse fail to save and name the line.

- The editor has tools to add a rule, remove one, or import a map. A map is JSON (a list of `{ from, to, status }`, or an object of old paths to new) or CSV. `parseRedirectMap` reads the same formats for code.
- An import hands the importer's redirects to discovery as one page with `source.kind` `redirect-map`. The plugin turns them into rules, keeps the rules of earlier imports, points an older rule at the newest address, and drops a rule for an address a page now has. A Contentful import emits one when a slug changes, so the old address answers with a 301 after a re-import. When a person has edited the rules, a re-import only adds: a rule for an address that has none is appended, and every line a person wrote stays as it is, even where the importer names another target. The redirects the importer records for the host's own redirect store are unchanged.
- When an edit moves a page, the same snapshot adds a 301 from the old address. A page counts as moved when the edit removed it and added one with the same bytes, or the same title or first heading, and each has one match. A deleted page has no redirect. `slugChanges` turns this off.
- `404.html` and `410.html` are built unless the site has its own, so an editor can restyle them by editing those files. `notFoundTitle`, `notFoundMessage`, `goneTitle`, and `goneMessage` set the words of the built ones.
- A `*` cannot fill in the host of an absolute target. `/go/* https://$1` could never match, so it is refused when you save. `/go/* https://example.org/$1` is fine.
- Among patterns, the one with the longer fixed start applies first, so `/a/b/*` beats `/a/*` whatever order they are in. Exact addresses come before patterns.
- On a CloudFront host, the Domains page refuses a rule the viewer-request function cannot apply: a 410, a `?name=value` condition, and a `*` anywhere but the end of a path. See [Plugin edge rules and origin routes](self-hosting/aws.md#plugin-edge-rules-and-origin-routes). The other hosts apply every rule.

### Origin routes

Origin routes lets one host serve Flagstage pages and keep some paths on an app you already run. Each route is a path and an origin: `/app/*` and `https://app.example.com`. Routes are set up in the Domains page, under its Routing tab, and are not listed with the other plugins. A route can be edited, turned off, or deleted. Each is checked when you save. The plugin's saved settings are the same as before, and `/plugins/origin-routes` goes to the tab. A route that is turned off stays in the list with `enabled: false` and sends nothing. Changing routes takes the `site.domains` permission.

A route is part of the site's draft. The Routing tab marks each route Applied when the live site has it as it is and Pending when it does not, and shows an Apply changes bar only while something is pending. Apply changes publishes the site's draft the way Go live does, including any page edits that have not gone live, so deploying the CDN configuration and rolling it back work as they do for any publish: restore an earlier version from History on the Overview page. The hostname list at the top of the tab chooses which hostname's addresses the table shows. Routes apply to every hostname of the site.

- A matching request goes to the origin with its method, headers, cookies, query string, and body. The origin's status, headers, and body come back as they are.
- A route wins over a Flagstage page at the same path. Add both `/app` and `/app/*` to cover the path itself and everything under it.
- Routes belong to one site. Another site on the same host or distribution is not affected.
- `pnpm dev:sites` proxies the routes, so one can be tried with no AWS. An `http://localhost:PORT` origin works there. A deployed route needs `https`.
- In a deployed stack, the path patterns a distribution passes through are set when the stack is deployed. A route outside them does not route, and the site serves the path. See [Plugin edge rules and origin routes](self-hosting/aws.md#plugin-edge-rules-and-origin-routes) for both deployment shapes.

The plugin has no `discover`: a route is a choice about how a host is run, and an import has nothing to learn it from.

## Site-private plugins in a consuming site repo

A consuming site pins Core as a git submodule and keeps its own configuration beside it (see the README). A plugin that belongs to that site lives in the site repo, not in Core.

List its modules in the site's `flagstage.config.json`:

```json
{
  "domain": "sites.example.com",
  "plugins": ["./plugins/events.mjs", "@example/flagstage-tags"]
}
```

An entry is a path relative to that file, or a package installed in the site repo. Every process loads them once, before it reads the registry: the web boot, an import, a build, and the admin pages. A module that does not load fails with its name.

A module exports a plugin, a list of plugins, or a function that gets the host:

```js
// plugins/events.mjs
export default ({ z, definePlugin }) =>
  definePlugin({
    id: "events",
    label: "Events",
    settings: z.object({ feedUrl: z.string().default("") }),
    hooks: {/* ... */}
  });
```

Core is TypeScript and the host loads plugin modules with plain Node, so a module that imports `@flagstage/plugins` at run time would not load. The function form gets `z`, `definePlugin`, and `apiVersion` from the host and needs no import. A module written in TypeScript is compiled before it is loaded. It can `import type` from `@flagstage/plugins` for checking.

A site repository consumes Core through one `flagstage` dependency, pinned to a version, and keeps its own `flagstage.config.json` beside its site files. A plugin that belongs only to that site lives in the site repository, with its own tests, and the `plugins` list in that config file points at it. It can have settings, a server-side key, a proxy route, a browser module, and `discover`.

The plugin gets everything a built-in one gets: discovery on every import, per-site settings and secrets in the admin UI, routes, browser modules, editor tools. Nothing in Core knows its name.

To run it in the image, put the modules and their `node_modules` where the config says. The core image carries its own `flagstage.config.json`, so build a thin image on top of the Core image. [Consumer images](consumer-images.md) shows the whole overlay, with the config and brand as well, and sets `FLAGSTAGE_CONFIG` so one copy serves every process. Copying plugins alone looks like this:

```dockerfile
FROM registry.example.com/flagstage-core:vX.Y.Z
COPY plugins /app/plugins
COPY plugins /srv/plugins
```

`/app` is the working directory of the import task and the CLI. `/srv` is the web container's.

## Plugin API version

`PLUGIN_API_VERSION` is 1. A plugin states the version it was written for in `apiVersion`, and leaves it out to mean the current one. A host refuses a plugin written for a newer version, and names both. Adding an optional hook is not a version change. Changing the shape of an existing hook is, and Core would keep loading older versions only if the change allowed it.

`definePlugin` returns its argument, so a plugin package can export a typed definition without importing the registry. The hook types are exported from `@flagstage/plugins`.

## Test a plugin

- Call `registerPlugin` in the test, and `unregisterPlugin` after.
- `discoverPlugins({ importer, pages })` returns the claims, the config, and the replaced pages, with no database or crawl.
- `PluginBuild.create({ configText, readFile })`, then `page(path, html)` and `finish()`, runs the build hooks without a site on disk. `buildSite` in `@flagstage/sitebuild` runs them on a directory.
- `runPluginRoute` runs a route with a `Request` and a static `secrets` resolver.
- `runPublishHooks({ configText, site, readFile, secrets, states, fetch })` runs the `publish` hooks with a mock `fetch`. The Search tests use it against a fake Algolia.
- `describeSettings(schema)` shows the form fields the admin page will draw.

## What is not wired yet

- `publish` runs when a live tree is synced. A site whose plugins have no `publish` hook pays for one read of its plugin config.
- `generate` receives `changed`. A full build sets `all`. The incremental build used by publish runs plugin hooks too and passes the pages it rebuilt or removed, with `all` false. It still calls `generate` with the whole index and writes every file, and only the files whose bytes differ are published, so a plugin that uses `changed` may skip work but must not leave a file out. A plugin that reads a file in `generate` gets the current source. The incremental build is used only while the plugin config and each plugin's `version` are the same as in the last build, so bump `version` when `index` or `transform` change. Facts a plugin adds with `index` are kept between builds as JSON.
- On CloudFront, publish compiles exact `redirect` and `rewrite` rules, a `redirect` with one `*` at the end of its path, `keepQuery`, `query-rewrite`, and `origin` rules. Other patterns, a `?name=value` condition on `from`, `gone`, `response-header`, and the `404.html` and `410.html` pages are applied by the app's preview routes and `pnpm dev:sites` only. The Domains page refuses a redirect rule that falls in the first group on a CloudFront host, so it is not accepted and then ignored. Until the stack applies the rest, a CloudFront host does not send the noindex header or serve the custom error pages.
- A plugin with a page of its own adds a Next.js route in `apps/web`. A plugin cannot ship React from outside Core yet. The generated settings form and the Secrets section are available to every plugin.
- The editor has no image upload yet. Publish processes an `<img>` an edit adds and measures a file the asset map does not list.
