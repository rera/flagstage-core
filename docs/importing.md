# Importing

Paste a URL and start an import. Core detects the importer from that URL. A WordPress site serves the REST API at `/wp-json`. That importer reads the public pages, the WordPress sitemaps, and the public page and post lists. It does not need a plugin on the WordPress site. Any other site uses the public website crawler. That crawler reads `robots.txt` and `/sitemap.xml` when they exist, and follows links from `/` when they do not. A caller can also pass an explicit list of URLs.

Defaults: 5,000 pages and 20,000 assets, set in Admin under Settings, Importer. Link depth defaults to 6 (`IMPORT_MAX_DEPTH`).

A scripted import can change the caps for one run. `flagstage import <url> --account <slug> --max-pages 25000 --max-assets 100000` sets them, and `IMPORT_MAX_PAGES` and `IMPORT_MAX_ASSETS` set them for every import that process runs. A flag wins over the variable, and the variable wins over the Admin setting. Pages can be 1 to 1,000,000 and assets 1 to 10,000,000. A value outside that range stops the command instead of being rounded. The import logs the caps it uses when it starts.

The crawler leaves 200 milliseconds between two requests to the site, across all of its workers, so it makes at most 5 requests a second whatever the render concurrency is. A site of 20,000 pages and 10,000 files takes about 100 minutes at that rate before any rendering or storing. `IMPORT_HOST_INTERVAL_MS` changes the pause for every import a process runs, from 0 to 60000. Use a shorter one only on a site you run, because the pause is what keeps the crawl from loading the site it reads. On AWS, set it in the import task definition's environment.

By default the public crawler renders each page in headless Chromium, waits for the page to stop making requests (up to `IMPORT_RENDER_TIMEOUT_MS`, 10 seconds by default and never more than 60), and imports the page as it then stands. Content a script adds, and the links and images in it, are imported. `IMPORT_RENDER=http`, or `--render http` on the CLI, reads only the HTML the server sends, which is faster and lighter on the source site but misses that content. Pages render up to `IMPORT_RENDER_CONCURRENCY` at a time (4 by default, 1 to 16). Raise it only with more memory on the import task. `robots.txt` and the `FlagstageCrawler` user agent apply as they do in `http` mode. Every request the browser makes, including redirects and requests the page's own scripts start, goes through the same public-address check as the plain fetch, and the browser does not download images, because the crawl copies them itself. The scripts stay in the imported pages, as they do in `http` mode. If Chromium cannot start, the import fails and says to set `IMPORT_RENDER=http`. A page the browser cannot render is read without scripts.

The fidelity report lists missing assets, CSS backgrounds, pages that depend on a plugin (forms, search, calendars, logins, comments), and shared blocks that were left in the page because they were not an exact match. Overview describes each of those blocks in one plain sentence. The technical note stays on the import and is not shown there. Forms that collect a visitor's input, including a form on a subdomain of the imported site, are pointed at the site form endpoint and stored as lead forms. Login, comment, cart, checkout, payment, and file-upload forms on that site are removed and noted. A search form is left for the Search plugin, which replaces it with its own box. Forms that post to another site are left as they were. Contact Form 7 and Gravity Forms are mapped by the WordPress importer. Blocks that match on most pages are stored once under `_inc/` and referenced from the pages. Pages that share a structure become a template under `_templates/`. A site skill is written to `.flagstage/skills/`, and a drift manifest records which pages use each include. When the import finds a list page it can measure, it sets up the Pagination plugin with the measured page size, numbering, and address style, and the build turns dated articles into listing pages. Otherwise the plugin's own discovery sets up a News list, and section and tag lists where the pages have sections and tags. Every plugin gets a look at the pages, so embeds, tag manager snippets, and pagers are handed to the plugin that owns them. See [Write a plugin](plugins.md). Preview and the live site omit those files.

The New site dialog keeps one address field. After the address is entered it shows the detected importer, and the choice can be changed before the import starts. The web process records the site and starts a one-off import task. Locally, with no cluster set, the same import runs in the web process. The site Overview shows the stage, pages found, pages done, and skipped pages while the crawl runs. When the import finishes, and before Go live, Overview lists pages, shared sections, page types, and blocks that stayed on their pages. It also lists a search box, sign-in form, comment form, checkout, or file upload that was removed, and any form that still points at the old site. That list does not stop Go live. The import stores the source. Preview and Go live build the public files from it, stitching includes. The first import becomes live only after someone chooses Go live. That first publish is refused when the built pages are missing text, links, images, or pages from the import. A generated listing and a pagination URL that now redirects are not missing. A later publish warns about a removed page or a large loss of text and still goes live. In development, `pnpm dev:sites` serves the published files. Add `{slug}.localhost` to your hosts file and open it on that server's port.

Go live, publishing an edit, and a scheduled publish copy the site's redirects into the CloudFront key value store. A visitor who requests a stored path, including a query string such as `/?p=ID`, gets a 301. Any other request is a published file. A site whose redirects would exceed the store limits does not go live. Those limits are in [Deploy on AWS](self-hosting/aws.md).

Leave the source unset and detection chooses the importer. The public crawler's id is `public`. [Write your own importer](importers.md) to register another one.

## Sizing the import task on AWS

On AWS each import runs as its own Fargate task, 2 vCPU and 4 GB with 4 pages rendering at a time and a 10 second idle wait. For a large headless-browser crawl, change that in Admin under Settings, Importer, in the Import task section. Only a platform admin can open or change these settings, not an account or site admin. Nothing changes until you set a value.

| Setting            | Values                                                                                     | Applied as                                     |
| ------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| CPU and memory     | A Fargate pair, from 0.25 vCPU and 0.5 GB up to 16 vCPU and 120 GB. They are set together. | The `cpu` and `memory` overrides of `RunTask`. |
| Render concurrency | 1 to 16                                                                                    | `IMPORT_RENDER_CONCURRENCY` on the task.       |
| Idle wait          | 1 to 60 seconds                                                                            | `IMPORT_RENDER_TIMEOUT_MS` on the task.        |

Fargate only accepts these pairs, and the page refuses any other:

| vCPU | Memory                      |
| ---- | --------------------------- |
| 0.25 | 0.5, 1, 2 GB                |
| 0.5  | 1 to 4 GB, in 1 GB steps    |
| 1    | 2 to 8 GB, in 1 GB steps    |
| 2    | 4 to 16 GB, in 1 GB steps   |
| 4    | 8 to 30 GB, in 1 GB steps   |
| 8    | 16 to 60 GB, in 4 GB steps  |
| 16   | 32 to 120 GB, in 8 GB steps |

Each rendered page costs memory, so raise the concurrency together with the memory. The settings apply to imports started from the web app on AWS. Local imports and the CLI keep using the environment variables. The stack needs no change for the task size, since the task definition reserves no CPU or memory per container.

If the import task stops before the import finishes, for example when it runs out of memory, the run is marked failed with the stop reason the next time the site page is opened or its status is polled. ECS keeps the record of a stopped task for about an hour. After that the run is failed without a reason. The check needs the `ecs:DescribeTasks` permission on the web task role, which the stack grants. Update the stack to get it. Without it the check logs a warning and the run stays as it was.
