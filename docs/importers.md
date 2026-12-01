# Write your own importer

An importer is a registered source. It has an id, a label, a detector, and a `run` function. `run` returns an `ImportResult`: pages, assets, redirects, forms, a fidelity report, and stats. `runImport` looks the id up in the registry, stores the result, and writes progress onto the import row.

When a run does not pass `source`, detection runs every detector against the entered URL and picks the best match. The public crawler is the fallback. Its id is `public` and its label is `Public website`. Its detector does not match a site, and it has no WordPress knowledge.

This repository ships three importers.

| Id           | Label          | Module                                         |
| ------------ | -------------- | ---------------------------------------------- |
| `public`     | Public website | `packages/importer/src/importers/public.ts`    |
| `wordpress`  | WordPress      | `packages/importer/src/importers/wordpress.ts` |
| `contentful` | Contentful     | `packages/importer/src/contentful/importer.ts` |

A fork adds another source as a new module plus one `registerImporter` call in `packages/importer/src/registry.ts`. A Squarespace importer, for example, lives in that module. It supplies its own detector. The generic crawler stays generic.

## Register

```ts
import { registerImporter, type Importer, type ImportResult } from "@flagstage/importer";

export const acme: Importer = {
  id: "acme",
  label: "Acme",
  async detect(url, fetchPage) {
    const origin = new URL(url);
    origin.pathname = "/";
    origin.search = "";
    origin.hash = "";
    const response = await fetchPage(new URL("/acme.json", origin).toString());
    if (!response || response.status >= 400) return null;
    const body = new TextDecoder().decode(response.body);
    if (!body.includes('"acme"')) return null;
    return { match: true, confidence: 0.9, evidence: "The site served /acme.json." };
  },
  async run(options) {
    await options.onProgress?.({ pagesFound: 1, pagesDone: 0, skipped: [] });
    const result: ImportResult = {
      pages: [
        {
          path: "index.html",
          body: new TextEncoder().encode("<!doctype html><title>Acme</title>"),
          contentType: "text/html; charset=utf-8"
        }
      ],
      assets: [],
      redirects: [],
      forms: [],
      report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
      stats: { pages: 1, assets: 0, pagesFound: 1, pagesDone: 1, skipped: [] }
    };
    await options.onProgress?.({ pagesFound: 1, pagesDone: 1, skipped: [] });
    return result;
  }
};

registerImporter(acme);
```

Call `registerImporter` in the process that runs the import, and import that module before `runImport`. The built-in importers register when `@flagstage/importer` loads. With no cluster set, the web process runs the import. With `ECS_CLUSTER` and `IMPORT_TASK_DEFINITION` set, the import task is `apps/worker`. Registering an id that is already present replaces that source.

`runImport` takes an optional `source`. Leave it unset and detection chooses the importer. Pass an id to force one. These three call sites start a run today:

- `apps/web/src/dispatch.ts`
- `apps/worker/src/main.ts`
- `apps/cli/src/commands.ts`

```ts
await runImport({
  db,
  store,
  siteId,
  importRunId,
  sourceUrl,
  appOrigin,
  caps,
  source: "acme"
});
```

`listImporters()` returns the registered ids. `getImporter("acme")` returns the source `runImport` will call. `detectImporter(url, fetchPage)` returns the choice `{ id, label, confidence, evidence }`. `detectImporterAction` in `apps/web/src/detect-importer.ts` is that call for a signed-in user. The New site dialog calls it after an address is entered and submits the chosen id as `source`. A run with no `source` argument reads `options.source` on the import row, then detects.

## Detectors

`detect(url, fetchPage)` returns `{ match, confidence, evidence }` or null.

`fetchPage` reads one URL and returns `{ status, body, contentType }`, or null. `runImport` passes the same function the crawl uses. The default follows redirects and calls `fetch`. Return null when this importer does not recognize the site. Do not throw for a site of a different kind. A throw is treated as no match.

`match` is true only when this importer should run. `confidence` is a number. The highest confidence wins. Equal confidence is broken by id, alphabetically, so the result does not depend on registration order. `evidence` is one short sentence a person can read.

The public importer is not in that contest. When nothing matches, the choice is `public`, confidence 0, evidence `No importer recognized this site.`

The WordPress detector requests `/wp-json` on the origin of the entered URL. It matches when the body is a JSON object whose `namespaces` include `wp/v2`. A plain page, a 404, or some other JSON object does not match.

## Result

`pages` and `assets` are the snapshot files. `path` is the object key under the snapshot prefix, such as `index.html`, `about/index.html`, or `assets/logo.png`. `body` is the bytes. `contentType` is stored with the object. Pages are written first, then assets. A repeated path keeps the later write.

`redirects` are stored as 301 rows: `fromPath`, `toPath`, and `source`. `forms` are stored as lead forms: `formKey`, `name`, and `page`. A `formKey` that already exists for the site is left as it is.

`report` is the fidelity report.

| Field            | What it holds                                                       |
| ---------------- | ------------------------------------------------------------------- |
| `forms`          | `{ page, kind, detail }` for a form that was found                  |
| `plugins`        | `{ page, kind, detail }` for something left behind                  |
| `missingAssets`  | Paths that did not answer                                           |
| `cssBackgrounds` | Missing files that were referenced from CSS                         |
| `uncertain`      | `{ page, kind, detail, explanation? }` for a block left on the page |

Return the pages as imported. `runImport` extracts shared blocks after `run` returns. See [Shared blocks](#shared-blocks). Set `uncertain` to `[]` unless the source already knows about a block it left inline.

`stats.pages` and `stats.assets` are the totals stored on the import row when the run finishes. Also set `pagesFound`, `pagesDone`, and `skipped` (`{ path, reason }`). Overview reads those fields, and an optional `stage` string, while the import runs.

## Options and progress

`options` carries `sourceUrl`, `appOrigin`, `siteId`, and `caps`. `runImport` calls `readImportCaps`, which is the only place that chooses the page and asset caps. Each comes from the run's `capOverrides` when it has one (the CLI flags or `IMPORT_MAX_PAGES` and `IMPORT_MAX_ASSETS`), and otherwise from platform importer settings (defaults 5,000 and 20,000). `maxDepth` is the depth passed for the run (`IMPORT_MAX_DEPTH`).

`options.fetchPage` reads `robots.txt`, sitemaps, assets, and any API an importer calls. `options.renderPage`, when set, reads the pages the crawl imports instead. `runImport` sets it to a headless browser unless `render.mode` is `http`. An importer that passes its options to `crawlSite` gets this for free.

`urls`, when set, is an explicit list of absolute URLs or same-origin paths to import.

`config` is the importer's own settings. `runImport` reads it from `import_run.options.config`, and a caller can pass `config` to `runImport` to override it. Each importer validates its own shape. `secrets` holds named secrets for the run, such as the Contentful access token, in the clear and in memory only. `runImport` reads them from `import_run.options.secrets`, where each is sealed with AES-256-GCM under a key derived from `BETTER_AUTH_SECRET` (`sealSecret` and `openSecret`), and removes them from the row as soon as they are opened, before the importer starts. A run that fails before then removes them too. Pass `secrets` to `runImport` to skip the row. Never put a secret in `config`, and never log `secrets`. `previous` reads a file from the site's latest snapshot by its path, and is set when the run imports into a site that already has one. An importer uses it to make a re-import a delta. See [Contentful importer](contentful-importer.md).

`fetchPage` reads one URL and returns `{ status, body, contentType }`, or null. `runImport` sets it. The default follows redirects, sends `User-Agent: FlagstageCrawler`, and calls `fetch`. The public crawler and the WordPress importer both require it.

`store` and `capturePrefix` stream each captured file as it is fetched. `runImport` sets both. Progress is a set of small files under `progress/` in that prefix, each listing what finished since the one before. A later run with the same prefix skips pages already listed there. `runImport` uses the prefix of `import_run.options.captureRun` when it is set, and the run's own prefix otherwise. Retry sets `captureRun`, so a new run continues from the capture of the run it replaces. When a run starts, it removes the captures of the site's other failed runs. A run that finishes removes its own.

`onProgress` receives `{ stage, pagesFound, pagesDone, pagesProcessed, skipped }`. `stage` is `discovering`, `crawling`, or `rewriting`. `pagesProcessed` counts finished pages and matches `pagesDone`, which the current site page reads. `runImport` merges that object onto the import row and notifies the site page, at most once every few seconds, and sends `skipped` only when it grew. The same write keeps `updatedAt` current while the run works, so a running import with no recorded task whose row has not been written for five minutes is treated as dead: Retry replaces it and Delete no longer waits for it. A run only starts from `queued`. If a retry or a delete takes a run away while its process is still working, the next write finds it and the process stops without changing the run or the site. Call `onProgress` as the source makes progress. The final `stats` object replaces it when the run completes, so copy the same fields onto `stats`.

A thrown error fails the run. The message is stored on the import row, and the site status becomes `failed`. An unknown `source` fails the same way.

## The public crawler

`packages/importer/src/crawl.ts` is the generic crawl. `publicImporter` in `packages/importer/src/importers/public.ts` is the registered source. Its id is `public`. The type of a source is `Importer` in `packages/importer/src/interface.ts`. The result type is `ImportResult` in `packages/importer/src/types.ts`.

`crawlSite` is that source's `run`. It fetches `/robots.txt` and obeys `Disallow` for `FlagstageCrawler` (or `User-agent: *` when that group is the one that matches). It reads every `Sitemap:` line and `/sitemap.xml`, follows sitemap indexes and nested sitemaps, and gunzips `.gz` bodies. Those URLs are the page set, plus `/` when robots allows it. With no sitemap, it follows same-origin links from the seeds (default `/`) until a cap or `maxDepth` stops it. `urls` replaces that discovery. An explicit list does not also crawl the sitemap.

HTML is stored as `pages`. Other saved files are `assets`. A link to an imported page or asset is rewritten to a root-relative URL. A link to a page that was not imported stays absolute on the source origin. A form that collects a visitor's input is pointed at `{appOrigin}/f/{siteId}/{formKey}` and added to `forms`. The key is the page path plus the form's id, name, or position, so the same site imports to the same form. A form on a subdomain of the imported site is the same site, including a name under a multi-part suffix such as `.co.uk`. A form `annotatePage` already mapped is left to that importer. Search, login, comment, cart, checkout, payment, and file-upload forms on that site are removed and recorded as fidelity notes. Forms that post to another site are left in place and noted. A form inside an iframe embed is noted. The form endpoint stores text fields and does not store uploaded files. Site search markup is a fidelity note. Missing files are listed on the report. This crawler does not request WordPress URLs, and it does not record `/feed`, `/feed/`, `/index.php`, or `/?p=` redirects.

Workers default to 6 (`DEFAULT_CRAWL_CONCURRENCY`, clamped to 20) with 200ms between fetches to one host (`DEFAULT_HOST_INTERVAL_MS`). One pacer serves every worker, so the crawl makes at most 5 requests a second to the site however many workers it has. Pass `concurrency` or `hostIntervalMs` on `crawlSite`, or `hostIntervalMs` on `runImport`, to override them. `runImport` uses the Admin importer setting (Settings, Importer, Crawl pace) when it is not given `hostIntervalMs`. There is no environment variable for the interval or for concurrency.

When `store` is set, each file is written under `capturePrefix` as it is fetched and the result bodies are empty. The finished paths are listed under `progress/` next to them. Each page is stored as the site served it under `raw/` and, once rewritten, under `files/`, so a later `crawlSite` with the same prefix and origin skips the pages already listed and rewrites from the original. A page skipped because the site answered 4xx, other than 408 and 429, stays skipped. A page skipped for a server error, a timeout, a request to slow down, or no response is fetched again, and so is a page's linked files that failed. Pages already finished are read again for the files they link, so a resumed crawl fetches the files of pages it finished before the failure. Without `store`, the result still carries the bytes.

`crawlSite` accepts optional `seeds`, `redirects`, and `annotatePage`. A specialized importer uses those to add starting paths, redirects, and per-page notes, then returns the same `ImportResult`. The public importer passes none of them. `parseRobots`, `collectSitemapPages`, and `maybeGunzip` are the discovery helpers. The WordPress importer keeps its own seeds and can call the same helpers. It already gunzips the WordPress sitemap responses.

After each page it calls `onProgress` with the stage, pages found, pages processed, and any skipped path. An origin that does not answer throws `The site did not answer.` A crawl whose robots rules leave no allowed page throws `robots.txt disallows this crawl.`

`stats.pages` on this crawler counts pages visited, including a page that was skipped. `stats.assets` counts files saved as assets. `pages.length` is the HTML that was kept.

## The WordPress importer

`packages/importer/src/importers/wordpress.ts` registers id `wordpress` and label `WordPress`. It does not need a plugin on the WordPress site. It reads the public site and the public REST API, then calls `crawlSite`.

The run seeds `/` plus every same-origin URL in `/wp-sitemap.xml` and `/sitemap_index.xml`. It also seeds the first page of `/wp-json/wp/v2/pages` and `/wp-json/wp/v2/posts` (`per_page=100`). Each listed post or page with an id gets a redirect from `/?p=<id>` to that path. The run also records redirects from `/feed`, `/feed/`, and `/index.php` to `/`.

Contact Form 7 and Gravity Forms markup is mapped to lead forms. The generic form pass does not map those again. Other forms on the page are still picked up. Comment forms (`wp-comments-post`), login (`wp-login.php`), `tribe-events`, and `wp-calendar` are fidelity notes. The generic crawl still notes site search.

## Assets

Before discovery, `runImport` runs one asset step for every source (`rehostAssets` in `packages/importer/src/assets.ts`). It copies the media that pages, templates, and stylesheets load from any host into `assets/hosted/`, rewrites each reference to it across pages, templates, includes, feeds, and stylesheets, and writes `.flagstage/assets.json`: old address to site path, plus each image's size. Media means the `img`, `source`, `video`, and `audio` sources, `srcset`, the lazy-loading `data-*` attributes, a video's poster, share images and icons in the head, `url()` and `image-set()` in styles, a feed's icon and logo, and a web app manifest's icons. `packages/importer/src/media-refs.ts` lists these places. A link to another site is not media and stays as it is, unless it points at an address that was copied for another reason, and then it points at the copy.

A response is kept only when its Content-Type says image, font, video, or audio. Active content such as SVG, HTML, XML, and JavaScript is never stored on the site's origin. An SVG, or a file served as `application/octet-stream`, stays on its host and is not reported as missing. The page fetch takes a per-request size limit by content type and an abort signal (`FetchRequest` in `types.ts`), so `MediaDownloads` refuses an image or font over 32 MB from the response headers, before reading the body, and `close()` cancels what is still downloading once the asset step returns or the import fails. An image or font is limited to 32 MB, a video or audio file to 64 MB, and the media from other hosts to 256 MB together, and the import's asset cap applies. Once a file does not fit in the 256 MB, nothing more is downloaded. A failed or refused download leaves the address in place and lists it in the report. A file on the imported site's own host that has an extension is crawled as before. One with no extension, such as an image service address, is fetched and kept when the server says it is media.

The crawl passes each page and stylesheet to a `MediaDownloads` (`media.ts`) as soon as it is captured, so a signed address is fetched while it is still good. The asset step takes the answers from it and downloads only what the crawl did not see. An importer that calls `crawlSite` gets this from the `media` option and needs to do nothing. One that stores files itself, as the Contentful importer does, lists them in `ImportResult.assetRewrites` so they are in the map, and can reuse `downloadAssets` for the downloads. One that keeps files on their host on purpose lists that host in `ImportResult.linkedHosts`.

`import_run.options.assets.hosts` for one run, plus `rehostHosts` in the site's Images plugin settings, name hosts to copy every file from. `import_run.options.assets.skipHosts`, plus `skipHosts` and the `providers` hosts in the Images settings, name hosts to copy nothing from. See [Images](plugins.md#images).

## Plugin discovery

After `run` returns, `runImport` hands the pages to the plugin registry. Every registered plugin has a `discover` function, and each one is asked about the pages. An importer does not detect widgets, pagers, embeds, or scripts itself, so a new plugin finds its content for every source with no change here.

An importer takes part by returning pages. Set `source` on a page file when the source has more than HTML:

```ts
const page: CapturedFile = {
  path: "story/one/index.html",
  body,
  contentType: "text/html; charset=utf-8",
  source: { kind: "contentful.entry", data: entry }
};
```

`source.kind` names the shape. The WordPress importer sets `wordpress.post` with the post id, type, and link. The public crawl sets nothing. Plugins see `ctx.importer`, the id of the source.

The result is `.flagstage/plugins.json` (per-site enable and settings), `.flagstage/discovery.json` (what was found, rejected, and left out), the pages with claimed regions replaced, and `report.pluginClaims`. See [Write a plugin](plugins.md#import-discovery) for the claim contract, conflict rules, sampling, and re-imports. A plugin from a consuming site's repo takes part like a built-in one.

`runImport` takes an optional `existingPlugins`, the site's current `plugins.json`. An entry a person set is left alone. `import_run.options.discovery` sets `sample` (a number of pages, or `"all"`) and `minConfidence` for one run. `rediscoverFiles(files, { importer })` runs discovery on a stored snapshot's source, so a plugin added later finds its content without a new crawl.

## Shared blocks

After `run` returns, `runImport` looks for blocks that repeat across the HTML pages: header, nav, footer, alert bar, newsletter, cookie banner, sidebar, and the head tags the pages share. Finding those blocks does not call a model.

A block is extracted only when the same bytes, after the current-page nav marker is removed, occur on more than half of the pages. The marker is `active`, `current`, `selected`, `is-active`, `is-current`, or `open` on a class, or an `aria-current` attribute. The block is written to `_inc/`, and the page span is replaced with:

```html
<!--#include virtual="/_inc/header.html" active="/news" -->
```

`active` is the href that had the marker. `@flagstage/sitebuild` puts `class="active" aria-current="page"` back on the first `<a href="/news">` when it builds the page. Other marker spellings are not written back. The publish check compares visible text, links, and images after splicing those markers out of the tags. It does not parse the page and write it back out.

A body block is named from what it is, best clue first: its `header`, `footer`, or `nav` element or its `banner`, `contentinfo`, or `navigation` role, a class such as `newsletter` or `sidebar`, its `id`, then the first heading in it (`_inc/opening-hours.html`). Only a block with none of these is numbered, `_inc/section-1.html`. A name that is taken gets `-2`, `-3`.

### The head

Head tags are not separate blocks. Before shared blocks are extracted, the import routes the repeated head tags to the place that owns them, in this order. It does the same for every source, because it reads the pages and not the importer.

1. **Third-party scripts become Tags.** A script with an `https` address on another host that loads `async`, `defer`, or as a module, and an inline snippet that loads a script from another host, become `customTags` in the [Tags plugin](plugins.md#tags), and are removed from the pages (head and body). They start off, so nothing runs until a person has reviewed each one on the Tags page and turned it on, and they wait for the visitor like any other tag in the default `opt-in` mode. The same snippet on many pages is one entry. Each keeps its attributes (`data-*`, `crossorigin`, `integrity`, `type="module"`), and the entries keep the order the scripts had in the page. Hosts under the source site's domain are its own, so a site imported from `blog.example.com` keeps the scripts it serves from `static.example.com`.
   - An inline snippet is a tag only when the address it assigns to the `src` of the script element it creates is third-party. A snippet that only mentions another address (a link, an API call, a comment) is not, and neither is one whose `src` is built at run time or is first-party.
   - A snippet that differs from page to page only by the page's own address becomes one tag, not one per page. The address is a string in the code, not an object key, that is exactly the page's public path (`/news/story/` for `news/story/index.html`), or that path on the source site's own origin. Another subdomain, another spelling of the path, a query, or a fragment is not the page's own. It is replaced by the page's path as the browser reports it, with `/x`, `/x/`, and `/x/index.html` read as the same page, and the tag's path conditions list the pages the snippet came from, so it runs only there. This needs the same snippet on at least two pages and never applies to the home page. A snippet that differs in anything else (a slug or id, a query, an attribute, another page's address) stays one tag per page, as does one the import cannot read with certainty.
   - A script from a public library host (a jQuery or Bootstrap CDN, for one) or a consent manager is left in the page, because the site's own scripts need the library first and a consent manager has to run before consent. So is a script with an address that loads in place (no `async`, `defer`, or `type="module"`), because the scripts after it may call it, and a snippet that uses `document.write`, which would replace the page if it ran late. A loader snippet whose script address the import cannot read, such as one passed in as an argument, is left in the page too. Those that load from a third party run before the visitor chooses, so each one is a `sync-script` row in the fidelity report's `plugins` list, once however many pages carry it, for a person to review.
2. **Site-level share tags become SEO settings.** When one `og:site_name`, `twitter:site`, or `og:image` value is on more than half of the pages, it becomes `siteName`, `twitterSite`, or `defaultImage` and is removed from the pages that have it. A page with another value keeps its own. A shared `og:image` also turns on `preferDefaultImage`, so the pages that had it keep that share image and do not take their first content image instead. A value a person already set is not replaced, and nothing moves when SEO is off.
3. **Everything else that repeats goes in one file.** Tags that are the same on more than half of the pages (icons, fonts, `preconnect`, stylesheets, charset, viewport, first-party scripts, structured data) are written once to `_inc/site-head.html`, which Overview calls Site head. Each page has one directive where its first such tag was and the rest are cut. A `meta` whose name has a different value on any page (an article's `og:type`, for one) stays in every page, so no page gets two. A shared script or stylesheet that comes after one of a page's own scripts or stylesheets also stays in the pages, so the include never changes what runs first. A page's own title, description, canonical link, robots tag, and `og:title`, `og:description`, `og:url`, `twitter:title`, and `twitter:description` always stay in the page.

Because the include is one file, a page that had only some of the shared tags gets all of them, and a tag that sat between two shared tags is now after the include. A `noscript` fallback for a third-party tag is not a script, so it stays in the page, or in the site head when most pages have it. The [SEO step](seo.md#imported-sites) reads the head include as if its tags were in the page.

A copy that is only close, or a cluster of similar copies where no one version is on most pages, stays in the page. `report.uncertain` lists it. `detail` is the internal note. One call to the importer decision model (Admin, Settings, Importer) then writes `explanation`, a single plain sentence for the site owner, for every flagged block together. The model id is the stored setting. There is no environment variable. When the model is off, missing, or the reply is not one plain sentence, `explanation` is `This page's {section} is a little different from the shared one, so we kept it on the page.` `{section}` is a plain name such as footer, header, sidebar, or navigation, and `section` when the block has no plain name. A miss is a missed include. The page is still the original bytes outside any span that was replaced.

One page is left unchanged. Files under `_inc/`, `_templates/`, and `.flagstage/` are not scanned. Assets, redirects, forms, and the other report fields are left as the source returned them.

## Page types

After extraction, `runImport` groups the pages by structure. Text and class names are ignored. A repeated row of the same child counts as one shape, so two listings of different lengths can match. A type is kept only when at least two pages share that shape. The names are `article` (one article with a heading), `listing` (a repeated row of links), and `page` (anything else). When two shapes would share a name, only the larger shape is kept.

Each kept type is written to `_templates/<type>.html`: the includes stay, `active` becomes `{{path}}`, a listing keeps one example item, and the text becomes `{{title}}`, `{{heading}}`, `{{text}}`, or `{{url}}`. A new page of that type starts from the template.

`.flagstage/skills/site/SKILL.md` names the includes, the page types, and the site-edit tools. Prefer an include when the same block is on many pages. `.flagstage/drift.json` records each include's sha256 and the pages that link it, including the `active` value. `.flagstage/baseline.json` records each original page's text, links, and images, and which crawled listing pages a generated list or a 301 replaces.

On the first Go live, a page that inlines or drops an include is reported as drift. Drift does not stop the publish. Missing text, links, images, or pages do. The site stays in preview, and the edit page lists what is missing. A later publish runs a smaller check against the previous public files (a removed page, a deleted image, or a large loss of text) and still goes live. The same list is kept on the import report, and a chat line is added when the site already has a thread. A form action or a button formaction that still resolves to the imported site is stored on the import report as `legacyForms`. Overview lists it with the removed forms. It does not stop Go live.

## Listings

Lists are the [Pagination plugin](plugins.md#pagination)'s. The import writes `_templates/listing.html` when it finds article pages, and sets up the plugin in `.flagstage/plugins.json`. It does not write `.flagstage/listings.json`.

If the crawl has listing pages (a page that mostly links to dated articles, plus its paginated siblings), the importer measures them and writes the result as Pagination settings: a list for each measured group, with its own `pageSize`, and the `numbering` and `urlScheme` that keep the crawled page numbers.

| The crawled list                        | Pagination setting                                | Its pages                                                 |
| --------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| Newest first, `/news/page/2/`           | `numbering: fresh`, `urlScheme: path`             | The same addresses, with no redirect                      |
| Newest first, `?page=2` or `?offset=12` | `numbering: fresh`, `urlScheme: page` or `offset` | The same addresses, served by an edge rule                |
| Oldest first, any address               | `numbering: stable`, `urlScheme: path`            | `/news/page/2/`. Page 1 is the oldest and keeps its items |

A crawled address that the plugin does not serve (`/news/page/2.html`, `/news/2/`, or `?page=2` on a stable list) becomes a 301 to the same page. A crawled page that the plugin writes at the same address is replaced, and the baseline counts it as covered. Numbering and address scheme are site-wide, taken from the first list measured. A list that was numbered the other way cannot keep its page numbers, so its pages count from the other end, a crawled address the plugin does not write is a 301 to its landing page, and the fidelity report says so. No 301 starts at an address the plugin writes, because the host checks redirects before files. A list that is not covered stays as a normal page and is named in the fidelity report (`uncertain`, kind `listing`).

The template keeps the crawled item card and pager. Header and footer stay includes. The pager links are oriented by page number: on a newest-first list, "Older" is the `next` link, because the next page number is older.

A list whose measurements disagree is sent to `decide` in `@flagstage/ai`. Which model runs, whether it runs, and the confidence threshold are the platform importer settings in the database. The default model is Claude Haiku 4.5 on Bedrock (`global.anthropic.claude-haiku-4-5-20251001-v1:0`). The default threshold is 0.6. A platform admin changes the settings. There is no environment variable. When the decision model is off, the measured guess is used. The reply is kept only when the page size and the item selector match the crawl. If the model is unavailable or the reply does not match, the measured guess is used and the report says the decision was low confidence.

If the Pagination entry of an earlier import was changed by hand (`source: manual`), the import leaves it and the crawled lists as they are.

If no list can be measured, the plugin's own discovery sets it up. It finds the dated pages, reads the crawled pagers, and turns on with page size 24 and a News list at `/news`. A site that paged with `?offset=12` keeps that address style and page size. A list per section (`/sections/{section}`) is added only when at least two dated pages name a section, and a list per tag (`/tags/{tag}`) only when at least two have tags. They are entries in `groups`, so the site owner turns one off by removing it on the plugin's page. The starter listing template holds `<!--#listing pager -->` where the plugin draws the pager.

A site that already has `.flagstage/listings.json` from an earlier import keeps using the older listing engine, and the plugin stands down for it. The older engine reads dates from the HTML, numbers pages from the oldest, and rewrites only the newest page and the landing when an article is added. A new import does not write that file.

Edit `pageSize` on a group to change that list. For example, `"pageSize": 10` on the news group shows 10 per page.

The build reads dates from the HTML. JSON-LD `Article`, `NewsArticle`, and `BlogPosting` supply `headline`, `datePublished`, `articleSection`, `keywords`, and `description` or `image` when those are present. Missing fields fall back to `og:title`, `article:published_time`, `article:section`, and `article:tag`. A page with no date is left out.

The listing template repeats one item inside `<!--#listing item -->` … `<!--#listing /item -->`. Optional `<!--#listing prev -->` and `<!--#listing next -->` blocks are the pager. `{{title}}` is the group title, `{{heading}}` and `{{url}}` are the article, and `{{prev}}` and `{{next}}` are the links. Values are escaped. The include directives stay, so the header and footer are the shared files. Generated pages are written only under the build output.

Editing one article changes its list pages only. With stable numbering an edit changes the one numbered page that holds the article, and the landing when the article is among the newest. With fresh numbering a new article moves every page of the lists it is in, and an edit to an old one changes one. Publish builds incrementally: it reads the changed pages and the files the plugins ask for, and keeps the other pages' index records from the last build.

Preview and the live host do not serve `_inc/`, `_templates/`, or `.flagstage/`.
