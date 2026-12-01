# SEO

SEO is part of Core. Every site gets it, whether it was imported, written in chat, or built by hand. There is nothing to turn on. The one thing a site sets is the address of the live site, `origin`, which is its primary domain. An import sets it from the source site.

## What every site gets

- **Title and description.** A page with no `<title>` gets one from its first `<h1>`, then from its address. A page with no description gets one from its first real paragraph, cut at a word and under 155 characters. Header, navigation, footer, and aside text are never used.
- **Open Graph and Twitter cards.** `og:title`, `og:description`, `og:type`, `og:url`, `og:site_name`, `og:image`, `twitter:card`, `twitter:title`, `twitter:description`, `twitter:image`, and `twitter:site`. The share image is the page's own `og:image`, then its first content image, then the site's `defaultImage`. With `preferDefaultImage` on, `defaultImage` comes before the first content image. The card is `summary_large_image` when there is an image and `summary` when there is not.
- **Canonical link.** Every indexable page gets `<link rel="canonical">` built from `origin` and the page's address.
- **Structured data (JSON-LD).** `WebSite` on the home page, `BreadcrumbList` from the address, and `Article`, `NewsArticle`, `BlogPosting`, `Event`, or `Person` where the page's content or a `schemas` rule says so.
- **sitemap.xml.** Built at every publish from the pages of the build. One file lists every page until the site passes 50,000 URLs or 45 MB. Then `sitemap.xml` becomes an index of files.
- **robots.txt.** Allows crawling, lists `disallow` paths, and names the sitemap. A `robots.txt` file in the site wins. The `robots` setting replaces the generated text.
- **noindex off the live host.** Every host that is not `origin` or in `productionHosts` sends `X-Robots-Tag: noindex, nofollow`. An editor preview always sends it.

Without `origin`, a page still gets its title, description, and share tags, but there are no canonical links, sitemap, absolute share addresses, or `Sitemap:` line, because those need the site's address. A site that has never set `origin` also has no way to tell which host is the live one, so no host sends `noindex` from the rules (a preview in the app still does).

## What a page already says is kept

A tag a page has is never changed. A page's own `<title>`, `<meta name="description">`, `og:*` and `twitter:*` tags, canonical link, robots tag, and JSON-LD are its own settings, and they win over the site's defaults for that page. Running the defaults again over a page changes nothing.

To set a page's own values, ask the editor. It has two tools, `seo_get_page` and `seo_set_page`. `seo_set_page` takes a title, description, share image, canonical address, or `noindex`, and writes them as tags in the page's head. An empty string takes a description, image, or canonical away, so the default applies again. A page with `noindex` is left out of the sitemap, and gets no canonical, Open Graph, or structured data.

## Imported sites

The import runs two steps over every page (see `IMPORT_HTML_STEPS`): images, then SEO. They run after shared blocks are pulled out into `_inc/`, so a page may hold an include directive where a shared header or the shared head tags were.

- The source's titles, descriptions, canonicals, robots tags, and JSON-LD are kept as written.
- The SEO step fills what the source left out and a person may want to edit: the title, the description, and `og:title`, `og:description`, and `og:type`. They are written into the page.
- The shared head tags are in `_inc/site-head.html`. The SEO step reads that file as if its tags were in the page, so it adds a tag only when neither has it. A title, description, canonical link, or robots tag is never in the file, so each page still gets its own. A head include the step cannot open leaves the page for the publish.
- When one `og:site_name`, `twitter:site`, or `og:image` is on most pages, the import sets `siteName`, `twitterSite`, or `defaultImage` from it and removes the tag from the pages that have that value. The publish writes the tags back from the settings. A shared `og:image` also sets `preferDefaultImage`, so a page that had it keeps that image instead of taking its first content image. A person's own `preferDefaultImage` is not changed. A page with a different value keeps its own. An import leaves these tags in the pages when SEO is off, `metaTags` is off, or a person set a different value.
- It writes nothing that depends on the site's address: no canonical, no `og:url`, no absolute image address, no structured data. The address can change after an import, and a publish adds all of those from `origin`.
- Discovery sets `origin` from the home page's canonical link (or else the address most canonical links name, or else the address the site was imported from) and `productionHosts` to its host. It is the site's primary domain until someone changes it on the SEO page.

## Settings

The SEO page edits the `seo` entry of `.flagstage/plugins.json`. A site with no entry has the defaults. `"enabled": false` turns SEO off.

| Setting              | Default | What it does                                                                                                                          |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `origin`             | empty   | The live address, such as `https://www.example.com`. Canonical links, the sitemap, and absolute addresses need it                     |
| `productionHosts`    | empty   | More hosts that may be indexed. The host of `origin` is always one                                                                    |
| `noindexOtherHosts`  | `true`  | Send `X-Robots-Tag: noindex, nofollow` from every other host                                                                          |
| `metaTags`           | `true`  | Fill a missing title, description, and Open Graph and Twitter tags                                                                    |
| `canonical`          | `true`  | Add a canonical link to a page without one                                                                                            |
| `structuredData`     | `true`  | Add JSON-LD to a page without it for its type                                                                                         |
| `breadcrumbs`        | `true`  | Add a `BreadcrumbList`                                                                                                                |
| `siteName`           | empty   | The publisher in Article data, `og:site_name`, and the news sitemap's publication                                                     |
| `defaultImage`       | empty   | The share image for a page that has none, such as `/img/share.png`                                                                    |
| `preferDefaultImage` | `false` | Use `defaultImage` before a page's first content image. A page's own `og:image` still wins. An import turns it on with a shared image |
| `twitterSite`        | empty   | The `twitter:site` handle, such as `@example`                                                                                         |
| `schemas`            | none    | Structured data by address, such as `{ "match": "/events/*", "type": "Event" }`                                                       |
| `groupBy`            | `auto`  | `auto` writes one sitemap until it passes the limit. `path` and `section` always write an index with a file for each group            |
| `news`               | `true`  | Build `news-sitemap.xml` from NewsArticle pages published in the last `newsMaxAgeDays` (default 2)                                    |
| `disallow`           | none    | Paths `robots.txt` asks crawlers to skip                                                                                              |
| `robots`             | none    | The lines of `robots.txt`, one per line. They replace the generated file, and a `Sitemap:` line is added when there is none           |

Settings from before SEO moved into Core keep their names and meaning. The one default that changed is `groupBy`: a site that never set it now gets one `sitemap.xml` instead of an index with a file per collection. `"groupBy": "path"` brings the old layout back.

## Large sites

Pages are indexed one at a time as the build passes them, and only the small SEO record of each page is kept for the sitemap, so memory follows the number of pages and not their size. A sitemap file is closed at 50,000 URLs or 45 MB, whichever comes first. `sitemap.xml` is the one file for a site under the limit, and an index of `sitemap-{group}.xml`, `sitemap-{group}-2.xml`, and so on above it. A group is the first part of the address, or the page's section.

An incremental publish reads only the pages an edit reaches, takes the SEO records of the other pages from the previous build, and writes the sitemap again. A test publishes a site of 20,000 pages, then edits one and adds one, and checks that the diff is those two pages and the sitemap.
