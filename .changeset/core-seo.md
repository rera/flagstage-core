---
"@flagstage/plugins": minor
"@flagstage/importer": minor
"@flagstage/web": minor
---

SEO is now part of Core and runs for every site, with no plugin to turn on. A page with no SEO fields gets a title, a description from its first paragraph, Open Graph and Twitter card tags, a canonical link, and structured data (`WebSite` on the home page, `BreadcrumbList`, and article, event, or person data where the content says so). Tags a page already has are never changed. `sitemap.xml` is one file until a site passes 50,000 URLs or 45 MB, and then an index of files, and a publish of 20,000 pages is tested. `robots.txt` takes its lines from a new `robots` setting, and a site's own file still wins. The importer runs a new SEO step after the image step: it keeps the source's titles, descriptions, canonicals, and structured data, and fills a missing title, description, and Open Graph text tags. Editor previews now always send `X-Robots-Tag: noindex`. The SEO plugin keeps its id and settings, is on by default, and adds `metaTags`, `defaultImage`, `twitterSite`, and `robots`, and the editor tools `seo_get_page` and `seo_set_page`. `groupBy` defaults to `auto` (one sitemap until the limit) instead of an index with a file per collection; set it to `path` to keep the old layout.
