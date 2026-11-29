# Write a plugin

A plugin adds one capability to a site: a pager, an embed, a tag manager, a search connector, a proxy to a partner API. Core ships some. A consuming site repo can add its own, and an importer can hand the plugin a part of the site it is importing.

`registerPlugin` works like `registerImporter`. A plugin has an id, a label, a settings schema, and hooks. Every hook is optional.

- [Anatomy](#anatomy)
- [The hooks](#the-hooks)
- [Content index and collections](#content-index-and-collections)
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
| `collections`     | After every page has passed      | Item sources for collection blocks                |
| `transform`       | Each public page, during a build | The page's HTML as the output should have it      |
| `edge`            | After `generate`                 | Redirects and rewrites for the host               |
| `client`          | Once per build                   | Browser modules, run after consent                |
| `consentDefaults` | Once per build                   | Consent categories that are on before a choice    |
| `routes`          | At request time                  | Server routes, such as a proxy                    |
| `agentTools`      | When the editor starts           | Tools the editor can call                         |
| `skills`          | When a plugin is turned on       | Skill files for the site                          |
| `adminPage`       | When the Plugins page draws      | Tabs, permissions, a description                  |
| `discover`        | During an import                 | Whether a page, or a part of it, is this plugin's |
| `importHints`     | After discovery, once per plugin | The plugin's config for the site                  |

Build hooks are synchronous. A build is `buildSite` in `@flagstage/sitebuild`, and it runs from publish, import, and the editor. A site with no plugin that has a build hook builds exactly as before.

`ctx.settings` is the plugin's settings after the schema filled in defaults. `ctx.site` is `{ siteId, appOrigin }`.

### `index` and `generate`

Core reads every public page once and builds an index record for it. [The content index](#content-index-and-collections) lists what a record holds. `index` adds facts of your own, which land in `fields[pluginId]`.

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

`transform(html, page, ctx)` returns the page's HTML for the output. The source in the editor keeps the original. `transform` does not see other pages. Use `generate` for anything that needs the index.

## Content index and collections

Templates get structured data, not only HTML. Core keeps one record for every public page, and a page can show lists of those records.

### The index record

```ts
type PageFacts = {
  id: string; // what other records refer to
  type: string; // "article", "page", "video"
  path: string; // "news/story/index.html"
  url: string; // "/news/story/"
  title: string;
  description: string;
  date: string; // as the page declared it, or ""
  author: string; // names joined with a comma, or ""
  section: string; // the first category
  tags: string[];
  taxonomy: Record<string, string[]>; // category, series, tags, and any named taxonomy
  refs: string[]; // other records this page points at, by id or URL path
  image: string;
  imageAlt: string;
  imageWidth: number; // 0 when the page does not say
  imageHeight: number;
  fields: Record<string, unknown>; // what plugins add, keyed by plugin id
};
```

A record is made from the page, the same way for every import source:

| Field               | From                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                | `<meta name="flagstage:id">`, then JSON-LD `identifier`, then the file path                                                          |
| `type`              | `<meta name="flagstage:type">`, then `article` for a JSON-LD `Article`, `NewsArticle`, or `BlogPosting`, then `og:type`, then `page` |
| `title`, `date`     | JSON-LD `headline` and `datePublished`, then `og:title`, `article:published_time`, and the `<title>`                                 |
| `author`            | JSON-LD `author` (a name, a person, or a list of them), then `<meta name="author">`                                                  |
| `taxonomy.category` | JSON-LD `articleSection`, then `article:section`                                                                                     |
| `taxonomy.series`   | JSON-LD `isPartOf` of type `CreativeWorkSeries`, then `<meta name="flagstage:taxonomy:series">`                                      |
| `taxonomy.tags`     | JSON-LD `keywords`, then `article:tag`                                                                                               |
| `taxonomy.{name}`   | `<meta name="flagstage:taxonomy:{name}" content="Term">`, once for each term                                                         |
| `refs`              | `<meta name="flagstage:ref" content="/news/other">`, once for each, and JSON-LD `relatedLink`                                        |
| `image*`            | JSON-LD `image` (a URL, or an `ImageObject` with `caption`, `width`, `height`), then `og:image` and its `:alt`, `:width`, `:height`  |

An importer that has structured data writes it into the page this way, and every plugin reads it the same way. Nothing in a record names a site or a source.

The index is written on import and on publish, into the snapshot's build index, next to the include index. It is kept for a site that has `.flagstage/collections.json` or a plugin with a build hook turned on. A build after an edit starts from it, and replaces only the records of the pages that changed. Pages with collection blocks are rendered again when a record, `collections.json`, or a template changes, and left as they are otherwise.

### Field-aware templates

Collection items, archive pages, and Pagination list items use one small template syntax:

```html
<h3><a href="{{url}}">{{title}}</a></h3>
{{#if image}}<img
  src="{{image}}"
  alt="{{image.alt}}"
  width="{{image.width}}"
  height="{{image.height}}"
/>{{/if}} {{#if author}}
<p>By {{author}}</p>
{{else}}
<p>Staff</p>
{{/if}}
<p>{{category}}{{#if series}}, part of {{series}}{{/if}}</p>
<ul>
  {{#each tags}}
  <li>{{this}}</li>
  {{/each}}
</ul>
```

- `{{name}}` is HTML-escaped. A name is a field of the record, or a dotted path such as `image.alt` or `taxonomy.category`. A list prints its entries joined with a comma.
- Fields: `id`, `type`, `path`, `url`, `title` (also `headline`), `description`, `date`, `author`, `section`, `category` and `categories`, `series`, `tags`, `taxonomy.{name}`, `image`, `image.alt`, `image.width`, `image.height`, and `fields`.
- `{{#if x}}` is true for text, a number above zero, and a list with entries. `{{#unless x}}` is its opposite, and `{{else}}` is allowed in both.
- `{{#each list}}` repeats its body with `{{this}}`, `{{@index}}`, `{{@first}}`, and `{{@last}}`.
- A collection item also has `position`, `count`, `collection`, and `slot` (and `slot.lead`, `slot.top`, and so on, true for the slot the item is in).
- A template with a block that is not closed fails the build with the name of the template.

In a Pagination list item the older placeholders keep their meaning, so `{{title}}` and `{{path}}` are still the list's title and address. The field-aware names, and the blocks, work beside them.

### Collection blocks

A collection block puts a list of indexed pages inside any page. A home page or a hub can have several, each with its own filter and item template.

```html
<!--#collection name="latest" -->
<li><a href="{{url}}">{{title}}</a> {{date}}</li>
<!--#collection /-->

<!--#collection where="type=article,category=news" sort="-date" limit="3"
                template="_templates/card.html" /-->
```

A block with a body uses it as the template for one item. Without a body, `template` names a file under `_templates/`. Without either, a plain list is written. A block with no items writes nothing.

| Attribute | Meaning                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------- |
| `name`    | A collection in `.flagstage/collections.json`. Its attributes are the block's starting point                        |
| `source`  | `index` (default), or an item source a plugin provides, such as `related`, `curated`, or `archive`                  |
| `where`   | `key=value` pairs, joined by commas. `a\|b` means either. A key is `type`, `author`, `section`, `id`, or a taxonomy |
| `type`    | A shorter `where="type=..."`                                                                                        |
| `sort`    | `-date` (default), `date`, `title`, `path`. A page with no date goes last                                           |
| `limit`   | Items to show. 10 by default, 500 at most                                                                           |
| `exclude` | `self` leaves out the page the block is on                                                                          |

Other attributes go to a plugin's source. Values compare as slugs, so `category=News` matches a page in "news".

`.flagstage/collections.json` names collections so a block does not repeat them:

```json
{
  "version": 1,
  "collections": {
    "latest": { "where": "type=article", "limit": 6 },
    "tips": { "where": "category=tips", "template": "_templates/card.html" }
  }
}
```

A site with this file gets the index even with no plugin on. A block that names a collection that is not there, a source no plugin provides, a template that is not under `_templates/`, or a bad `limit` fails the build, and the message says which page.

A plugin provides a source with the `collections` hook:

```ts
collections: ({ settings }) => ({
  picks: ({ page, index, args }) =>
    index.pages
      .filter((candidate) => candidate.taxonomy.tags?.includes(args.tag ?? ""))
      .map((candidate) => ({ page: candidate, slot: "pick" }))
});
```

A source gets the page the block is on (or null), the whole index, and the block's attributes. It returns records, in order, and may give each a `slot`. The block's `limit` and template apply to what it returns. Two plugins cannot provide the same source name.

Pages that have blocks are held until every page is indexed, then written with the blocks filled. Blocks in a page a plugin generates are filled too. The older listing engine's pages (`.flagstage/listings.json`) do not fill blocks.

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
- Build hooks, client modules, and the page get no secret. Only a plugin's [routes](#routes) can read one.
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
    query: ["round"],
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

A video plugin that takes over YouTube iframes. The built-in Embeds plugin does this and more:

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
      html.replace(/<!--#embed provider="youtube" id="([\w-]+)" -->/g, youtubeFacade)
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

| Id              | Label               | What it does                                                                                             |
| --------------- | ------------------- | -------------------------------------------------------------------------------------------------------- |
| `forms`         | Forms               | Submissions and notification emails for the site's forms                                                 |
| `pagination`    | Pagination          | Dated pages as paged lists, in four modes, at path or query-string addresses                             |
| `embeds`        | Embeds              | YouTube and Vimeo videos that become a player when a visitor presses play                                |
| `tags`          | Tags                | Marketing and tracking tags, gated and ordered by consent category                                       |
| `feeds`         | Feeds               | `chrome.json` and per-type JSON feeds for an outside front end                                           |
| `seo`           | SEO                 | Sitemaps per collection and a news sitemap, robots.txt, canonical links, JSON-LD, noindex on other hosts |
| `redirects`     | Redirects           | Per-site exact and wildcard redirects, gone pages, custom 404 and 410 pages, a 301 when a page moves     |
| `related`       | Related content     | Related and recommended pages, from references first, then shared terms                                  |
| `curated`       | Curated collections | Lists an editor pins by hand: a lead and top items                                                       |
| `archives`      | Taxonomy archives   | A page for every term of a taxonomy, for the collections that opt in                                     |
| `live`          | Live feed           | Newest-first feed and poller for posts that publish often, like a live blog                              |
| `origin-routes` | Origin routes       | Selected paths, such as `/app/*`, that stay on an existing app origin                                    |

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

Embeds takes YouTube and Vimeo iframes. Discovery replaces each, and each `video` area an importer left, with `<!--#embed provider="youtube" id="..." title="..." -->`, and `transform` turns that into a link to the video. The link stays in the page and in the publish check. After the visitor has granted the plugin's consent category (`functional` by default, or `marketing`), a play button appears, and pressing it swaps in the player. Nothing loads from the video service before that. Turning `facade` off puts the player on the page after consent without waiting for a click. `privacy` uses `youtube-nocookie.com`.

### Tags

Tags is for the people who add tracking and marketing tags from SaaS and social platforms. Each platform is one field: a Google Tag Manager container id, a Google Analytics 4 id, a Meta pixel id, a TikTok pixel id, a LinkedIn partner id, an Amplitude API key. Other tags, such as chat widgets and popups, go in `customTags` with a script address or inline code and a consent category.

- Every tag is a browser module behind the one consent loader. Analytics tags (GA4, Amplitude) wait for analytics consent. Marketing tags wait for marketing consent. A custom tag names its category.
- Tags load in order: functional, then analytics, then marketing, then by each tag's `order`.
- `consentMode` is `opt-in`, where analytics and marketing tags wait for the visitor, or `opt-out`, where they run until the visitor declines. A consent banner calls `flagstage.consent.set({ analytics: true, marketing: false })`.
- An id is checked against the platform's shape before it can reach a page.
- Discovery finds each platform's snippet, including the Tag Manager and Meta `noscript` images, removes it from the page, and records its id. The vendor script then loads through the plugin, after consent.
- The editor has a `set_tag` tool, so a marketer can say "add the TikTok pixel 123" in chat.

Flagstage's own analytics beacon is not routed through Tags yet.

### Related content

Related adds the `related` collection source: `<!--#collection source="related" limit="4" -->`. For the page the block is on, it lists the pages that page points at first (`refs`, and a block's `refs="/a,/b"`), then pages that share terms with it. A shared series counts three, a shared category two, and any other shared term one. A tie goes to the newer page. The page itself is never listed.

| Setting      | Values                     | Meaning                                              |
| ------------ | -------------------------- | ---------------------------------------------------- |
| `limit`      | 1 to 50, default 4         | Items in a block, unless the block sets `limit`      |
| `mode`       | both, references, taxonomy | Where items come from. A block can set `mode` too    |
| `taxonomies` | list, default all          | Which taxonomies' shared terms count                 |
| `sameType`   | true by default            | Only suggest pages of the same type for shared terms |

Items have a `slot` of `recommended` (a reference) or `related` (a shared term). Discovery finds a list of internal links in an area that is marked as related: a class or id with `related` or `recommended` in it, or a heading such as "Related stories", "More stories", "Read next", or "You may also like". It keeps the list's own tags and the markup of its first item, and replaces the items with a block that has the links as `refs`. It turns the plugin on when two or more pages have such a list.

Related builds one term-to-page index per build. Each term contributes its first 1,000 pages, ordered by date and then path, to the candidates for a page. Every candidate keeps the same weighted score described above. This bound affects only a page whose best match shares nothing but a very common term and falls after those 1,000 pages; explicit references are never limited.

### Curated collections

Curated adds the `curated` source: `<!--#collection source="curated" list="home" -->`. A list has a `lead`, one pinned page, and `top`, more pages after it. A pin is a site path such as `/news/story/` or a record id. Items have a `slot` of `lead` or `top`, so a template can style the lead: `{{#if slot.lead}}`. A pin that is not in the site is skipped, so a page that was unpublished does not stop a build. The same page pinned twice shows once. A block that names a list that is not there fails the build.

The lists are the plugin's `lists` setting, so they are edited on its page in the admin, and a person or the editor can change them with the `pin` tool: "put the new report first on the home page". Each list is part of a draft and goes live with Go live.

Discovery finds a hand-picked list on a page, such as a "Featured" or "Top stories" area, and makes it a list named for the page (`home`). It keeps a list only when the pages it points at are in the import, and turns the plugin on only then.

### Taxonomy archives

Archives writes a page for every term of a taxonomy, such as `/category/news/`. It is opt-in for each collection and each taxonomy: nothing is generated until `archives` has an entry, and a site that has no archive pages never gets any.

| Setting (per entry) | Meaning                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `collection`        | A collection in `.flagstage/collections.json` whose pages get archives. Empty is every page |
| `taxonomy`          | `category`, `series`, `tags`, or a taxonomy a page names                                    |
| `base`              | Where the pages live, with `{term}`, such as `/category/{term}`                             |
| `title`             | The page title. `{term}` and `{taxonomy}` fill in                                           |
| `template`          | A file under `_templates/`. Empty uses `_templates/archive.html`, then a plain page         |

An archive page is a template with a block of the `archive` source. A template of your own can use `{{archive.title}}`, `{{archive.term}}`, `{{archive.slug}}`, `{{archive.taxonomy}}`, `{{archive.collection}}`, and `{{archive.count}}`, and writes the block itself:

```html
<h1>{{archive.title}} ({{archive.count}})</h1>
<!--#collection source="archive" collection="{{archive.collection}}" taxonomy="{{archive.taxonomy}}" term="{{archive.slug}}" -->
<li><a href="{{url}}">{{title}}</a></li>
<!--#collection /-->
```

An archive is one page, up to 500 items. A page of the site at an archive's address is replaced, and the publish check counts it as replaced. Discovery turns archives on when an import has pages for two or more terms under `category` or `series`, each linking to several pages.

### Feeds

Feeds publishes the site's navigation, footer, and alerts as `_content/chrome.json`, and a feed for each page and a paged list for each content type under `_content/`, for a front end that is not Flagstage. It is off until a site turns it on. It has a `generate` hook and no `discover`, because nothing in a crawled page says that a site wants a headless feed. See [Headless JSON feeds](feeds.md) for the formats, the settings, and a Next.js example.

### SEO

SEO keeps search indexing intact when a site moves to Flagstage. It needs one setting to be useful: `origin`, the address of the live site, such as `https://www.example.com`. Discovery sets it from the canonical links of the imported pages (the home page's, or else the origin most pages name), or from the address the site was imported from, and sets `productionHosts` to that host. Edit both on the plugin's page.

- Sitemaps are built from the pages of each build, so a publish regenerates them. `sitemap.xml` is an index. Each collection has its own file, `sitemap-{collection}.xml`, split at 50,000 URLs. A collection is the first part of the address (`groupBy` `path`) or the page's section (`section`). A page is left out when it has `noindex` or a canonical link that names another page. The site's own `404.html` and `410.html` are left out too.
- The news sitemap, `news-sitemap.xml`, lists NewsArticle pages dated within `newsMaxAgeDays` (default 2), in the Google News format. A page is a NewsArticle when its JSON-LD says so, or when a `schemas` rule says so.
- `robots.txt` allows crawling, lists `disallow` paths, and names the sitemap. A site that has its own `robots.txt` keeps it.
- A canonical link is added to a page that has none, from `origin` and the page's address.
- JSON-LD is added when the page does not already carry that type. `schemas` maps an address pattern to `Article`, `NewsArticle`, `BlogPosting`, `Event`, or `Person`, such as `{ "match": "/events/*", "type": "Event" }`. Without a rule, a page with `og:type` article is an Article and `profile` is a Person. Article data comes from the page's title, description, image, dates, section, tags, and `article:author`. An Event needs a start date, from `event:start_time` or the page's first `<time datetime>`, and reads `event:end_time` and `event:location`. A Person reads `profile:first_name` and `profile:last_name`. BreadcrumbList is built from the page's address, so the names of folders come from the path.
- Every host that is not the live host or in `productionHosts` sends `X-Robots-Tag: noindex, nofollow`. Until `origin` or `productionHosts` is set, every host sends it. Turn it off with `noindexOtherHosts`.

### Redirects

Redirects holds a site's rules in its own settings, so they travel with the site's snapshot and no site shares a limit with another. `rules` takes one rule per line: the old path, the new path, and an optional status. `/old/* /new/$1`, `/tmp /here 302`, and `/removed 410` are rules. A line can also be a CSV row, so a pasted spreadsheet works. Settings that do not parse fail to save and name the line.

- The editor has tools to add a rule, remove one, or import a map. A map is JSON (a list of `{ from, to, status }`, or an object of old paths to new) or CSV. `parseRedirectMap` reads the same formats for code.
- An import hands the importer's redirects to discovery as one page with `source.kind` `redirect-map`. The plugin turns them into rules, keeps the rules of earlier imports, points an older rule at the newest address, and drops a rule for an address a page now has. A Contentful import emits one when a slug changes, so the old address answers with a 301 after a re-import. When a person has edited the rules, a re-import only adds: a rule for an address that has none is appended, and every line a person wrote stays as it is, even where the importer names another target. The redirects the importer records for the host's own redirect store are unchanged.
- When an edit moves a page, the same snapshot adds a 301 from the old address. A page counts as moved when the edit removed it and added one with the same bytes, or the same title or first heading, and each has one match. A deleted page has no redirect. `slugChanges` turns this off.
- `404.html` and `410.html` are built unless the site has its own, so an editor can restyle them by editing those files. `notFoundTitle`, `notFoundMessage`, `goneTitle`, and `goneMessage` set the words of the built ones.

### Live feed

Live feed is for posts that editors publish many of in a short time, such as a live blog. Each post is its own dated page. The plugin builds a newest-first JSON feed from them, and a small browser module shows new posts on a page without a reload. It works on a static host. Nothing is pushed: the page asks for the feed on an interval.

A collection is one entry in the plugin's `collections` setting:

| Field         | Values                | Meaning                                                           |
| ------------- | --------------------- | ----------------------------------------------------------------- |
| `id`          | `final-round`         | Names the collection. A page marks where it shows with this id    |
| `match`       | prefix, section, tag  | What makes a dated page a post: its folder, its section, or a tag |
| `value`       | `live/final-round/`   | The folder, section, or tag. The default folder is `live/{id}/`   |
| `base`        | `live/final-round`    | Folder for the feed files. The default is `live/{id}`             |
| `pageSize`    | 1 to 100, default 20  | Posts in `posts.json`, and in each older segment                  |
| `pollSeconds` | 5 to 3600, default 30 | How often an open page asks for new posts                         |

- A post is a page with a publish time: JSON-LD `datePublished` or `article:published_time`, with the time and not only the day. Pages with no date are left out. Posts sort by that time, then by path.
- The feed carries each post's id (its file path), URL, title, date, description, image, and the inside of its first `<article>`, or `<main>`, without the title, scripts, and comments. A body over 32,000 characters is left out and the poller shows the description.
- `{base}/posts.json` holds the newest `pageSize` posts, `total`, and `older`, the address of the segment before them. `{base}/posts/{n}.json` are static segments of `pageSize` posts counted from the oldest, so a full segment never changes when a newer post arrives. Each segment links to the one before it.
- Publishing one post writes the post page, `posts.json`, and at most one segment that did not exist yet. Editing or removing an older post rewrites the segments from that post on. The incremental build indexes only the pages that changed and keeps the other posts' bodies from the last build, and a publish uploads only the files whose bytes changed.
- To show a feed, put `<section data-flagstage-live="final-round"></section>` on a page. The module fills it with the newest posts, checks `posts.json` on the interval (with a conditional request, and not while the tab is hidden), puts new posts on top, and shows an Older posts button that reads the segments. A post is shown once, by its id, so a repeat in two files or two polls does not appear twice. If more posts arrive between two polls than one page holds, the list starts over from the newest.
- Markup that is already in the section is used as it is: `[data-live-posts]` for the list and `[data-live-older]` for the button. Items in the list with `data-live-id` count as shown. The module fires a `flagstage:live` event on the section when it adds posts.
- The module needs no consent: it only reads the site's own files.

Discovery does not turn this plugin on. A site adds a collection in its Plugins page.

### Origin routes

Origin routes lets one host serve Flagstage pages and keep some paths on an app you already run. Each route is a path and an origin: `/app/*` and `https://app.example.com`. The plugin's page lists them as JSON, and each is checked when you save. A route is part of the site's draft and goes live with Go live.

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

[`examples/site-repo`](../examples/site-repo) is a complete example: a site repository with one `flagstage` dependency and a `scoreboard` plugin that has settings, a server-side key, a proxy route, a browser module, and `discover`. Its README covers creating a site repo, pinning a version, and upgrading. CI installs it from the packed packages and runs its tests.

The plugin gets everything a built-in one gets: discovery on every import, per-site settings and secrets in the admin UI, routes, browser modules, editor tools. Nothing in Core knows its name.

To run it in the image, put the modules and their `node_modules` where the config says. The image copies `flagstage.config.json`, so build a thin image on top of the Core image:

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
- `describeSettings(schema)` shows the form fields the admin page will draw.

## What is not wired yet

- `generate` receives `changed`. A full build sets `all`. The incremental build used by publish runs plugin hooks too and passes the pages it rebuilt or removed, with `all` false. It still calls `generate` with the whole index and writes every file, and only the files whose bytes differ are published, so a plugin that uses `changed` may skip work but must not leave a file out. A plugin that reads a file in `generate` gets the current source. The incremental build is used only while the plugin config and each plugin's `version` are the same as in the last build, so bump `version` when `index` or `transform` change. Facts a plugin adds with `index` are kept between builds as JSON.
- Importers do not write `article:tag`, `flagstage:taxonomy:*`, or `flagstage:ref` into the pages they build from structured entries yet, so a Contentful page has taxonomy only where its template already carried JSON-LD or meta tags. Related blocks it discovers still work, from their references.
- On CloudFront, publish compiles exact `redirect` and `rewrite` rules, `query-rewrite`, and `origin` rules. Patterns, a `?name=value` condition on `from`, `keepQuery`, `gone`, `response-header`, and the `404.html` and `410.html` pages are applied by the app's preview routes and `pnpm dev:sites` only. Until the stack applies them, a CloudFront host does not send the noindex header, serve the custom error pages, or follow the plugin's wildcard redirects.
- A plugin with a page of its own adds a Next.js route in `apps/web`. A plugin cannot ship React from outside Core yet. The generated settings form and the Secrets section are available to every plugin.
