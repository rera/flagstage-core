# Contentful importer

The `contentful` importer reads a Contentful space through the Content Delivery API and writes pages, a template for each page type, and the files those pages use. It is generic. It reads the space's content model and does not name any customer's types. The first target is pga.com (space `56u5qdsjym8c`, environment `master`). See [the importer guide](importers.md) for the framework it plugs into.

Only the space you configure is read. Nothing is written to Contentful. The importer does not read anything behind a member login or any secured content. An embargoed asset is skipped, and a sampled page that shows a sign-in form is not used.

Everything below about pga.com's model comes from an inventory of the site's GraphQL documents. It has not been checked against the space, because no token was available when this was built. The fixtures follow that inventory. See [What changes when the token arrives](#when-the-token-arrives).

## Design from the API backwards

| API                                   | Used for                                                                                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Content Types API (`/content_types`)  | The content model. Roles, fields, links, and validations are read from here.                                                                                                                                                         |
| Locales API (`/locales`)              | Locale codes and fallback chains. It is also the connection check: a bad token, space, or environment fails here with a plain message.                                                                                               |
| Entries API (`/entries`)              | Types with a sample limit. Ordered by `sys.createdAt` (the first publication). `locale=*` returns every locale. `include` resolves links in one request. Cursor pagination (`cursor=true`) is used, with skip and limit as fallback. |
| Assets API (`/assets`)                | Assets that links point at and `include` did not return, in batches of 30 IDs.                                                                                                                                                       |
| Sync API (`/sync`)                    | Types with no limit. A first run reads everything. A re-import sends the saved token and receives only changes and deletions.                                                                                                        |
| Images API (`images.ctfassets.net`)   | In `link` mode only. Pages keep Contentful's CDN URL and get `?w=` widths for `srcset`. In `rehost` mode the original file is copied.                                                                                                |
| GraphQL Content API                   | Not used. See below.                                                                                                                                                                                                                 |
| `@contentful/rich-text-html-renderer` | Not imported. Its node-to-HTML mapping is reimplemented in `richtext.ts`, so links and embeds go through the page index and asset plan.                                                                                              |

**Why REST and not GraphQL.** The GraphQL schema is generated per space, so a generic importer would have to introspect it and write queries for every type. It has a query complexity limit (about 11,000 entities per request, 100 per collection by default), an 8 KB request limit, and no sync or delta read. The REST API returns every field of every locale in one shape, resolves links with `include`, and has the Sync API. The pga.com site reads Contentful through GraphQL, so its field names come from that site's queries, but this importer does not need those queries.

**Limits it respects** (from the Contentful docs):

- Uncached requests: 55 per second on free plans and 78 on paid plans. The client paces itself to 25 per second, and on a 429 waits the seconds in `X-Contentful-RateLimit-Reset`, then retries. Server errors retry with a backoff of 0.5, 1, 2, and 4 seconds.
- Response size: 7 MB. A "response size too big" error halves the page size and retries.
- Request URI: 7,600 characters. ID lookups are batched at 30.
- Linked content: `include` goes to 10 levels. The importer asks for `linkDepth` (default 2) and fetches what is left by ID.
- Cursor pagination is used for reading a whole collection, because skip and limit slow down as the offset grows. If a response has no `pages` object and has `skip`, the space ignored the cursor and the client switches to skip and limit.
- The access token goes in the `Authorization` header and never in a URL. Pagination links from the API are rebuilt on the configured base, so the token is never sent to another host.

## Settings

Settings are stored on the import row (`import_run.options.config`). The access token is separate. It is a secret.

| Setting            | Default        | What it does                                                                                              |
| ------------------ | -------------- | --------------------------------------------------------------------------------------------------------- |
| `spaceId`          | required       | The space ID.                                                                                             |
| `environment`      | `master`       | The environment ID.                                                                                       |
| `region`           | `us`           | `eu` uses `cdn.eu.contentful.com`.                                                                        |
| `preview`          | `false`        | Read drafts through the Preview API. The Sync API is not available there, so every type is read by query. |
| `locale`           | space default  | A locale code. A field missing in it uses the fallback chain from the Locales API, like the API does.     |
| `contentTypes`     | `{}`           | Per type settings, keyed by content type ID. See below. Empty imports every type inferred as a page.      |
| `sampleLimit`      | none           | Entries per content type. Absent or `null` means every entry.                                             |
| `sampleOrder`      | `newest`       | Which entries a limit keeps: `newest` or `oldest` by first publication.                                   |
| `publicOrigin`     | import address | Where published pages are fetched from to derive templates.                                               |
| `templateSamples`  | `3`            | Published pages sampled per page type. `0` skips sampling and uses a plain template.                      |
| `assets`           | `rehost`       | `rehost` copies files into the site. `link` keeps Contentful URLs.                                        |
| `mode`             | `auto`         | `query` never uses the Sync API.                                                                          |
| `pagination`       | `cursor`       | `skip` forces skip and limit.                                                                             |
| `linkDepth`        | `2`            | Link levels resolved from an imported entry. Maximum 5.                                                   |
| `refreshTemplates` | `false`        | Derive templates again even when the previous import has one.                                             |

Per content type (`contentTypes.<id>`):

| Setting      | What it does                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------- |
| `include`    | `false` leaves the type out. Entries it links to are still resolved when a page needs them.         |
| `role`       | `page`, `element`, `data`, or `skip`. Overrides the inferred role.                                  |
| `limit`      | Entries for this type. Overrides `sampleLimit`. `null` means no limit for this type.                |
| `urlPattern` | Where one entry is published. See [URL patterns](#url-patterns).                                    |
| `fields`     | `slug`, `title`, `summary`, `body`, `image`, `date`: field IDs to use instead of the inferred ones. |

### Sample limits

`sampleLimit` is "up to N entries per type". A type's own `limit` wins, and `null` on a type means all of it. A limited type is read by query, ordered newest first (or oldest first), and stops at N. A full import is the same settings with no limit. A few hundred of each type for a spike:

```json
{
  "spaceId": "56u5qdsjym8c",
  "environment": "master",
  "sampleLimit": 300,
  "contentTypes": {
    "story": { "urlPattern": "/story/{slug}" },
    "page": { "urlPattern": "/pga-of-america/{slug}", "limit": null },
    "customPage": { "urlPattern": "/{route}/{slug}" },
    "storiesPage": { "urlPattern": "/stories" }
  }
}
```

The limit counts imported entries. People, tags, promo blocks, and the other entries a page links to are fetched as needed and do not count. A link to a page type entry that was not imported points at the same path on the live site.

### URL patterns

A pattern maps an entry to the path of its published page.

| Token                  | Value                                                                        |
| ---------------------- | ---------------------------------------------------------------------------- |
| `{slug}`               | The field with that ID. Any scalar field works.                              |
| `{route\|slug}`        | The first of these fields that has a value.                                  |
| `{yyyy}` `{mm}` `{dd}` | Year, month, and day of the entry's date field, or of its first publication. |
| `{type}` `{id}`        | The content type ID and the entry ID.                                        |

A slash inside a field value is kept, so `route: "partner/golf"` works. A value is decoded before it is split, so `%2F` is a slash too. A value with a `..` segment, plain or encoded, gives no path and the entry is skipped. A pattern is a plain path: settings with `?`, `#`, `\`, or a `.` or `..` segment are rejected, because pages are stored by path. A pattern with no `{token}` is one page, such as `/stories`. If a pattern has no value for an entry, the entry is listed under skipped pages. If two entries give the same path, the older keeps it, the other gets a short ID suffix, and the report lists both.

When no pattern is set, a page type gets `/<type-id-in-kebab-case>/{slug}` and a warning. Set the pattern to match the live site.

## What each content type becomes

The role comes from the model, in this order. A setting always wins.

1. The type ID ends in `Page`: **page**.
2. The type ID names a reusable block (nav, menu, footer, alert, banner, promo, cta, embed, widget, callout, quote, table, accordion, tab, card, testimonial, section, form, cookie, hero): **element**.
3. The type has a slug and a title field: **page**.
4. Anything else: **data**.

| Role      | Result                                                                                                                                                                                                                       |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page`    | One page per entry at its URL pattern, from the type's template.                                                                                                                                                             |
| `element` | One include fragment per entry at `_inc/contentful/<type>-<entry id>.html`. A page's chrome (header, footer, alert) is not rebuilt from these. It comes from the sampled public pages, which are already the real rendering. |
| `data`    | No page. The entry is kept for pages that link to it (a person, a tag).                                                                                                                                                      |
| `skip`    | Not read.                                                                                                                                                                                                                    |

Every imported type also gets `.flagstage/contentful/collections/<type>.json`: an index of ID, path, title, date, and update time. A plugin that builds a listing or a related-content block reads it. The importer does not build listings or pagers.

Fields are found by ID and type, with no customer names: the slug is a Symbol named `slug`, `permalink`, `path`, `route`, or `url`. The title is `title`, `headline`, `pageTitle`, `name`, `label`, or `heading`. The body is a Rich Text field named `body`, `content`, `text`, or `article`, else the first Rich Text field. The image is a link to an asset, preferring `image`, `heroImage`, `photo`, or `thumbnail`. The date is a Date field such as `publishDateOverride` or `publishDate`. With no date field, the entry's first publication time is used.

## Rich text, embeds, and assets

Rich text becomes HTML with the node mapping of `@contentful/rich-text-html-renderer`: paragraphs, headings 1 to 6, ordered and unordered lists, quotes, rules, native tables, links, and bold, italic, underline, code, superscript, subscript, and strikethrough marks. Bold and italic are `<strong>` and `<em>`. Text is escaped. A link whose address is not `http`, `https`, `mailto`, `tel`, or a site path becomes `#`.

An entry link becomes a link to its page, or to the live site if it was not imported, or plain text if the entry is not published. A rich text node the importer does not know is reported and its children are kept.

An embedded entry becomes what its fields show, in three tiers:

1. A renderer registered for the content type with `registerEmbedRenderer(typeId, fn)`. Return `null` to fall through.
2. Static content the model makes obvious: a table (an Object field of rows), a pull quote, a card (a title with a summary, text, an image, and a link), a list of links to pages from a many-reference field, and a page type entry shown as a link card. Nested entries (the cards in a section) are rendered inside.
3. Anything that looks like a widget is not rebuilt. It is written as an element with `data-flagstage-area`, `data-flagstage-kind`, and `data-flagstage-config` attributes, and recorded in `.flagstage/contentful/areas.json`. That covers a video provider with an ID, raw embed markup (kept inside the element), a form, and an entry that is only an ID, such as a coach promo. The next section says who takes them.

An embedded asset becomes `<figure><img>` (with the asset's description as alt text and its width and height), `<video>`, `<audio>`, or a download link.

Assets are named by their stable ID: `assets/contentful/<asset id>/<file name>`. In `rehost` mode a file is downloaded once through the importer's page fetch and only when a page reads it. A file that does not download is listed under missing assets and the page stays. In `link` mode the page keeps `//images.ctfassets.net/...` as `https:` and images get `?w=480`, `?w=960`, and `?w=1440` in `srcset`, which are Images API parameters. Embargoed assets (the `secure.ctfassets.net` host, which needs a signed URL) are never fetched.

## Templates

Contentful stores content. The layout lives in the site's front end. So each page type's template is derived from what that front end actually published.

1. For each page type, up to `templateSamples` imported entries are chosen, spread across the imported set. Each one's public URL is the type's pattern on `publicOrigin`. The existing public-site crawl (`crawlSite`, with an explicit URL list) fetches them. That brings along the pages' stylesheets, scripts, fonts, and images, honors `robots.txt`, paces itself per host, and maps forms to lead forms.
2. Each sampled page is paired with its entry. Every value of the entry is searched for in the page: text nodes, attribute values (meta tags, `alt`, `datetime`), JSON-LD, dates in a few formats, and asset URLs by asset ID. A match is replaced by a placeholder by splicing the original markup, so everything else stays byte for byte. The rich text field is found as the smallest element that contains the start and the end of the body text.
3. Linked entries are searched too (`author.name`). A list of linked entries (tags, authors, related pages, sections) that appears as a run of sibling rows becomes one repeated row. A list of different kinds of rows (page sections) becomes a single `{{{cf.<field>Html}}}` block that renders each linked entry. A tag link's address is bound from the tag label when the address ends in its slug.
4. The values found in the sampled pages are compared. A binding stays only if the same value is found in the same place in enough pages: one page is enough for a long value, two are needed for a short one. That is what keeps a tag called "Golf" from binding to a menu item called "Golf".
5. Things that change from page to page and are not an entry value are not copied. An embedded player that differs between pages, and a list of three or more links to other pages that the entry does not reference, are replaced by an element with `data-flagstage-area` and recorded as an area. A "More stories" list that is the entry's own reference field is bound as a repeated row instead.
6. The result is saved as `_templates/cf-<type id>.html`. If nothing could be sampled (no public page, a page that did not load, a sign-in form, or `templateSamples: 0`), a plain template is generated from the content model instead and the report says so.

The template language:

```
{{cf.title}}                the value, HTML-escaped
{{{cf.body}}}               rendered HTML (plain text, such as a Text field, is escaped)
{{cf.date|date:long}}       date: iso, ymd, long, medium, short
{{cf.title|json}}           for application/ld+json
{{cf.tag.label|slug}}       a slug
<!--cf:if image-->…<!--cf:end-->
<!--cf:each tags-->…{{cf.item.label}}…<!--cf:end-->
```

A path is a field ID, a field of a linked entry, or an alias: `title`, `summary`, `body`, `image`, `date`, `url`, whichever the type has. A page type linked from another page exposes only its alias fields and URL, so one page's tags or source line do not show up inside another.

A sampled page from a Next.js or Nuxt site carries that page's data for the site's client runtime (`__NEXT_DATA__`, `self.__next_f`, `window.__NUXT__`). Copied into a template, it would make the client redraw every page with the sample's content. Those scripts, and the framework's own `_next/static` and `_nuxt` bundles, are removed from the template and from the copied files, and the report says so. Imported pages are static. Stylesheets, fonts, and the site's own scripts are kept.

Templates are plain HTML. The importer's shared block pass runs afterward, so the header and footer that every page shares become `_inc/` includes. A later import reuses the saved template, including a person's edits to it, unless `refreshTemplates` is set. Editing `_templates/cf-<type>.html` changes every page of that type on the next import.

## Areas left for plugins

A pager, a related-content list, a video player, a form, and a third-party embed are features, not content. The importer notices them and does not build them. It leaves a marker in the page, an element with `data-flagstage-area`, `data-flagstage-kind`, and `data-flagstage-config`, and records each one in `.flagstage/contentful/areas.json`: the kind, where it is, the entry and field it came from, and the data a plugin would need.

`runImport` hands the pages to plugin discovery, as it does for every importer (see [Import discovery](plugins.md#import-discovery)). Each rendered page goes in as `{ path, html, source: { kind: "contentful.entry", data: { sys: { id, contentType }, fields } } }`, so a plugin can read the entry as well as the HTML. A plugin claims the markers it handles with `findAreas`:

| Area kind                          | Plugin       | What it does                                                                                                                                                                 |
| ---------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `video`                            | Embeds       | Replaces an entry marker whose config has `provider` and `id`. A config-free template marker is replaced only when the page source has one YouTube or Vimeo provider and ID. |
| `embed`, `consent-script`          | Embeds, Tags | Their usual discovery claims the iframes and known tag snippets inside the markup. The rest is not claimed.                                                                  |
| `form`                             | Forms        | Claims the marker, turns Forms on, and leaves the marker in place.                                                                                                           |
| `related`, `listing`, `pagination` | Pagination   | Claims a list of links once the site has two or more dated pages. The marker or list stays in place.                                                                         |

A site-private plugin can claim any of these kinds the same way. The importer has no list of plugins and no detection that a plugin already does: a `video` area only carries the provider and ID the entry names.

The import writes `.flagstage/plugins.json` and `.flagstage/discovery.json` like the WordPress and public crawl imports. A marker that no plugin claimed stays in the page, and the fidelity report lists it (one row per area, with the first page and a count when it repeats), so a person can see what was left behind. With very large imports discovery scans a sample (see [Sampling](plugins.md#sampling)), so a non-replacing claim may be missing for pages outside it and the report may list an area that a plugin would have taken.

## Repeated imports

An import is the same entry to the same path every time: the path comes from the URL pattern and the entry's own fields, and an asset's path from its ID. A re-import into the same site writes the same files and does not duplicate anything.

Each import saves `.flagstage/contentful/state.json`: sync tokens, the path of every page, which templates were derived, and the stylesheets and scripts copied from sampled pages. For types read through the Sync API it also saves `sync-store.json.gz`, because a delta only carries what changed.

On a re-import:

- A type with no limit sends its saved sync token and receives the entries that changed and the ones that were deleted. A deleted entry's page is not written again. Assets and deletions have their own sync streams. A new full sync is made when the saved state is for another space or environment.
- A type with a limit is read again by query. That is a few hundred entries.
- A page whose slug changed gets a 301 from its old path to its new one.
- Templates, and the files taken from sampled pages, are reused from the previous snapshot. Sampling does not run again.

The Sync API returns every locale, so a different locale does not need a new sync. Sync is also not used with the Preview API, which does not offer it.

A re-import writes a new snapshot. Edits made to imported pages after the import are not merged into it. A person's edits to a template are kept, edits to a page are not.

To re-import, run the import again against an existing site. With the command line, add `--site <site id>`. See [Using it](#using-it).

## Using it

**Admin.** In New site, enter the published site's address, then choose Contentful under Importer. The form takes the space ID, environment, access token, locale, and a sample limit. "Check connection" lists the space's content types with what each becomes, its URL pattern, and its number of entries. Each can be included or left out, given its own limit, set to become a page, a block, or data, and given a URL pattern. "Dry run" reports per type what would be imported, the first few paths, and whether each public page answers. Both need permission to add sites to the account. The dry run does not request loopback, private, or link-local addresses, including through a redirect. For local development against a site on `localhost`, an operator can set `FLAGSTAGE_ALLOW_PRIVATE_FETCH=1` in the web process's environment. The token is sent to the server when you check, dry run, or import. On import it is sealed with AES-256-GCM using a key derived from `BETTER_AUTH_SECRET`, stored on the import row, and removed from the row as soon as the import task opens it. It is not shown again, not logged, and not written to the snapshot or the report. The web process and the import task both need `BETTER_AUTH_SECRET`, and the AWS template already gives both.

**Command line.** The token is read from `CONTENTFUL_ACCESS_TOKEN` and is never stored.

```bash
export CONTENTFUL_ACCESS_TOKEN=...   # a read-only Content Delivery API token
pnpm flagstage contentful dry-run --url https://www.pga.com --config pga.json
pnpm flagstage import https://www.pga.com --account pga --name "PGA" --source contentful --config pga.json
pnpm flagstage import https://www.pga.com --account pga --source contentful --config pga.json --site <site id>
```

**Dry run.** It makes read requests only: the content types, an entry count and a few entries per included type, and a request for each sampled public page. It writes nothing. Run it first.

**Mock server.** For tests, `FLAGSTAGE_CONTENTFUL_API_BASE` points the importer at another API host. It is read from the process environment only, never from import settings.

## What it does not do

- It does not read the Content Management API or any space it was not given a token for.
- It does not import content behind a member login, embargoed assets, or the dynamic apps' data (leaderboards, coach tools). Those stay on the site that serves them.
- It does not build listings, pagers, search, or related content. See areas, and the plugins that take them.
- It does not read Contentful's preview or draft content unless `preview` is set with a Preview API token.
- It does not carry over redirects or the site's other URLs. Slug changes between imports are redirected.
- It does not keep Contentful's tags, taxonomy, or scheduled publishing. Only published content is read.

## When the token arrives

A read-only Content Delivery API token for space `56u5qdsjym8c`, environment `master`, is all that is needed. Then:

1. Run `flagstage contentful dry-run` with no `contentTypes`. It lists every type the space has. Compare the inferred roles and field mapping with the inventory and set `contentTypes` where they differ. Types that the pga.com code never queries will show up here.
2. Confirm each page type's URL pattern against the live site. The report prints the first paths and the status of the public page for each.
3. Check the field names the inventory guessed: `slug` and `route` on `Page` and `CustomPage`, `publishDateOverride`, `person`, `tags`, `recommended`, and `related` on `Story`, and what the rich text embeds are called. Anything the importer cannot place appears in the report.
4. Run a sampled import (`sampleLimit` around 300) and review the templates. Look at `_templates/cf-story.html` and at the areas.
5. Remove the limit for a full import. The 4,400 or so stories are about nine Sync requests at 500 per page, plus ID lookups for the linked entries and one download for each asset file.

Open questions the token will answer: the real type IDs and field IDs, how many entries each type has, whether the space has more than the default locale in use, whether rich text bodies embed types the inventory does not list, whether any asset is embargoed, and whether cursor pagination is enabled on the space.
