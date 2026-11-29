---
"@flagstage/plugins": minor
"@flagstage/importer": minor
"@flagstage/publish": patch
---

Add the SEO and Redirects plugins. SEO builds sitemaps per collection and a news sitemap, robots.txt, canonical links, and JSON-LD for Article, Event, Person, and BreadcrumbList, and sends noindex from every host that is not a production host. Redirects keeps exact and wildcard rules, gone pages, and custom 404 and 410 pages per site, imports a redirect map from CSV or JSON and from any importer, and adds a 301 when an edit moves a page. Edge rules gain wildcard patterns, `gone`, and `response-header`, and the preview routes and `pnpm dev:sites` serve the site's 404 and 410 pages with the right status. An `importHints` result can set `merge: true` to add to an entry a person set, and Redirects uses it so a re-import adds new 301s without changing hand-written rules. Publish leaves out the edge rules the CloudFront function cannot apply yet.
