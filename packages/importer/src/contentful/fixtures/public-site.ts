import type { Fetched, PageFetch } from "../../types";
import type { Asset, Entry, Link, RichTextNode } from "../types";
import { dateText } from "../template";
import { FIXTURE_SITE, slugify, type FixtureSpace } from "./space";

/**
 * A stand-in for the published pga.com front end: the HTML a Next.js app
 * would render from the fixture space. It is deliberately independent of the
 * importer's own renderer. The markup is the fixture author's guess at the
 * real site's structure, not a copy of pga.com.
 *
 * `fetchPage` answers like the importer's page fetch: robots.txt, pages by
 * path, stylesheet and script files, and image bytes for Contentful URLs.
 */

const encoder = new TextEncoder();

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);

function html(body: string, status = 200): Fetched {
  return { status, body: encoder.encode(body), contentType: "text/html; charset=utf-8" };
}

function field<T = unknown>(entry: Entry, id: string): T | undefined {
  const byLocale = entry.fields[id];
  if (!byLocale) return undefined;
  return (byLocale["en-US"] ?? Object.values(byLocale)[0]) as T | undefined;
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export type PublicSiteOptions = {
  origin?: string;
  /**
   * Where "More stories" comes from. `computed` lists other stories the entry
   * does not reference. `referenced` lists the entry's own recommended stories.
   */
  more?: "computed" | "referenced";
  /** Add the Next.js data script and client bundles a real Next.js page carries. */
  next?: boolean;
  /** Paths that answer 404, such as pages behind a login. */
  missing?: string[];
  /** Paths that answer with a sign-in form. */
  gated?: string[];
};

export function createPublicSite(space: FixtureSpace, options: PublicSiteOptions = {}) {
  const origin = options.origin ?? FIXTURE_SITE;
  const entries = new Map(space.entries.map((entry) => [entry.sys.id, entry]));
  const assets = new Map(space.assets.map((asset) => [asset.sys.id, asset]));
  const stories = space.entries
    .filter((entry) => entry.sys.contentType?.sys.id === "story")
    .sort((left, right) => ((left.sys.createdAt ?? "") < (right.sys.createdAt ?? "") ? 1 : -1));
  const requests: string[] = [];

  const imageUrl = (id: string | undefined, width = 1200) => {
    const asset = id ? assets.get(id) : undefined;
    const file = asset ? field<{ url: string }>(asset as unknown as Entry, "file") : undefined;
    if (!file) return "";
    return `${file.url.startsWith("//") ? "https:" : ""}${file.url}?w=${width}&fm=jpg`;
  };
  const assetText = (id: string | undefined) => {
    const asset = id ? (assets.get(id) as Asset | undefined) : undefined;
    return asset ? (field<string>(asset as unknown as Entry, "description") ?? "") : "";
  };
  const linkId = (value: unknown): string | undefined => (value as Link | undefined)?.sys?.id;

  const chrome = (inner: string, title: string, head = "") => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | PGA of America</title>
<link rel="stylesheet" href="/_next/static/css/app.css">
${head}
</head>
<body>
<div class="alert-bar"><span>The PGA Championship starts Thursday.</span> <a href="https://www.pga.com/events/pga-championship">Watch live</a></div>
<header class="site-header">
<nav class="site-nav"><a href="/">Home</a> <a href="/stories">Stories</a> <a href="/events">Events</a> <a href="/tags/golf">Golf</a></nav>
</header>
<main>
${inner}
</main>
<footer class="site-footer">
<form action="/newsletter" method="post" class="newsletter"><label>Email <input type="email" name="email"></label><button type="submit">Subscribe</button></form>
<p>Copyright PGA of America</p>
</footer>
${options.next ? `<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"title":"${esc(head.slice(0, 60).replace(/\s+/g, " "))}"}}}</script><script src="/_next/static/chunks/main-abc123.js" defer></script>` : ""}
<script src="/site.js"></script>
</body>
</html>
`;

  const bodyHtml = (node: RichTextNode): string => {
    switch (node.nodeType) {
      case "text":
        return esc(node.value ?? "");
      case "paragraph":
        return `<p>${(node.content ?? []).map(bodyHtml).join("")}</p>`;
      case "heading-2":
        return `<h2>${(node.content ?? []).map(bodyHtml).join("")}</h2>`;
      case "unordered-list":
        return `<ul>${(node.content ?? []).map(bodyHtml).join("")}</ul>`;
      case "list-item":
        return `<li>${(node.content ?? []).map(bodyHtml).join("")}</li>`;
      case "blockquote":
        return `<blockquote>${(node.content ?? []).map(bodyHtml).join("")}</blockquote>`;
      case "hyperlink":
      case "entry-hyperlink":
        return `<a href="#">${(node.content ?? []).map(bodyHtml).join("")}</a>`;
      case "embedded-asset-block":
        return `<figure><img src="${imageUrl(linkId(node.data?.target), 800)}" alt=""></figure>`;
      case "embedded-entry-block":
      case "embedded-entry-inline": {
        const target = entries.get(linkId(node.data?.target) ?? "");
        const label = target
          ? (field<string>(target, "quote") ??
            field<string>(target, "headline") ??
            field<string>(target, "title") ??
            "")
          : "";
        return `<div class="embed">${esc(label)}</div>`;
      }
      default:
        return (node.content ?? []).map(bodyHtml).join("");
    }
  };

  const storyPage = (entry: Entry): string => {
    const title = field<string>(entry, "title") ?? "";
    const summary = field<string>(entry, "summary") ?? "";
    const date = field<string>(entry, "publishDateOverride") ?? entry.sys.createdAt ?? "";
    const person = entries.get(linkId(field(entry, "person")) ?? "");
    const tags = (field<Link[]>(entry, "tags") ?? []).map((tag) => entries.get(tag.sys.id));
    const imageId = linkId(field(entry, "image"));
    const video = field<{ provider: string; id: string }>(entry, "heroVideoEmbed");
    const index = stories.findIndex((story) => story.sys.id === entry.sys.id);
    const referenced = entries.get(linkId(field(entry, "recommended")) ?? "");
    const refs = (field<Link[]>(referenced as Entry, "articlesCollection") ?? []).map(
      (item) => entries.get(item.sys.id) as Entry
    );
    const more2 =
      options.more === "referenced"
        ? refs
        : Array.from(
            { length: 4 },
            (_, offset) => stories[(index + 5 + offset) % stories.length] as Entry
          ).filter((story) => story !== entry);
    const body = field<RichTextNode>(entry, "body");
    const ld = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      headline: title,
      datePublished: date,
      description: summary
    });
    return chrome(
      `<article class="story">
<p class="story__eyebrow">${esc(String((field<Record<string, string>>(entry, "cat") ?? {}).category ?? ""))}</p>
<h1 class="story__headline">${esc(title)}</h1>
<p class="story__dek">${esc(summary)}</p>
<div class="story__byline">By <a class="story__author" href="/coach/${person?.sys.id ?? "x"}">${esc(field<string>(person ?? entry, "name") ?? "")}</a> <time datetime="${date}">${dateText(date, "long")}</time></div>
<figure class="story__hero"><img class="story__hero-img" src="${imageUrl(imageId)}" alt="${esc(assetText(imageId))}"><figcaption>${esc(field<string>(entry, "heroCaption") ?? "")}</figcaption></figure>
${video ? `<iframe class="story__video" src="https://www.youtube.com/embed/${video.id}" title="Video"></iframe>` : ""}
<div class="story__body">
${body ? (body.content ?? []).map(bodyHtml).join("\n") : ""}
</div>
<ul class="story__tags">${tags.map((tag) => `<li class="story__tag"><a href="/tags/${slugify(field<string>(tag as Entry, "label") ?? "")}">${esc(field<string>(tag as Entry, "label") ?? "")}</a></li>`).join("")}</ul>
</article>
<section class="story__more"><h2>More stories</h2><ul class="story__more-list">${more2
        .map(
          (story) =>
            `<li><a href="/story/${field<string>(story, "slug")}">${esc(field<string>(story, "title") ?? "")}</a></li>`
        )
        .join("")}</ul></section>`,
      title,
      `<meta name="description" content="${esc(summary)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:image" content="${imageUrl(imageId)}">
<script type="application/ld+json">${ld}</script>`
    );
  };

  const pagePage = (entry: Entry): string => {
    const headline = field<string>(entry, "headline") ?? "";
    const description = field<string>(entry, "metaDescription") ?? "";
    const body = field<RichTextNode>(entry, "content");
    const imageId = linkId(field(entry, "image"));
    return chrome(
      `<article class="page">
<p class="page__eyebrow">${esc(field<string>(entry, "eyebrow") ?? "")}</p>
<h1 class="page__title">${esc(headline)}</h1>
<img class="page__image" src="${imageUrl(imageId, 1000)}" alt="${esc(assetText(imageId))}">
<div class="page__content">
${body ? (body.content ?? []).map(bodyHtml).join("\n") : ""}
</div>
</article>`,
      headline,
      `<meta name="description" content="${esc(description)}">`
    );
  };

  const section = (id: string): string => {
    const target = entries.get(id);
    if (!target) return "";
    const type = target.sys.contentType?.sys.id;
    if (type === "basicCta") {
      return `<section class="cp-section cp-cta"><h2>${esc(field<string>(target, "headline") ?? "")}</h2><p>${esc(field<string>(target, "body") ?? "")}</p><a class="button" href="${field<string>(target, "externalLink")}">${esc(field<string>(target, "buttonText") ?? "")}</a></section>`;
    }
    if (type === "testimonialV2") {
      return `<section class="cp-section cp-testimonial"><blockquote>${esc(field<string>(target, "quote") ?? "")}</blockquote><p>${esc(field<string>(target, "name") ?? "")}, ${esc(field<string>(target, "role") ?? "")}</p></section>`;
    }
    if (type === "accordion") {
      return `<section class="cp-section cp-accordion"><h2>${esc(field<string>(target, "title") ?? "")}</h2><details><summary>Who can partner?</summary>Any golf brand.</details></section>`;
    }
    const cards = (field<Link[]>(target, "cards") ?? field<Link[]>(target, "tabs") ?? []).map(
      (card) => entries.get(card.sys.id)
    );
    return `<section class="cp-section cp-cards"><h2>${esc(field<string>(target, "title") ?? "")}</h2>${cards
      .map(
        (card) =>
          `<div class="card"><h3>${esc(field<string>(card as Entry, "title") ?? "")}</h3><p>${esc(field<string>(card as Entry, "description") ?? "")}</p></div>`
      )
      .join("")}</section>`;
  };

  const customPage = (entry: Entry): string => {
    const title = field<string>(entry, "pageTitle") ?? "";
    const imageId = linkId(field(entry, "heroImage"));
    const sections = (field<Link[]>(entry, "contentSections") ?? []).map((item) =>
      section(item.sys.id)
    );
    return chrome(
      `<div class="custom-page">
<div class="hero"><h1>${esc(field<string>(entry, "heroHeadline") ?? title)}</h1><p class="hero__body">${esc(field<string>(entry, "heroBody") ?? "")}</p><img class="hero__image" src="${imageUrl(imageId, 1600)}" alt="${esc(assetText(imageId))}"></div>
<div class="sections">
${sections.join("\n")}
</div>
</div>`,
      title,
      `<meta name="description" content="${esc(field<string>(entry, "pageDescription") ?? "")}">`
    );
  };

  const storiesHub = (entry: Entry): string => {
    const label = field<string>(entry, "label") ?? "Stories";
    return chrome(
      `<div class="stories-hub"><h1>${esc(label)}</h1><p class="stories-hub__intro">${esc(field<string>(entry, "heroText") ?? "")}</p>
<ul class="stories-hub__list">${stories
        .slice(0, 6)
        .map(
          (story) =>
            `<li><a href="/story/${field<string>(story, "slug")}">${esc(field<string>(story, "title") ?? "")}</a></li>`
        )
        .join("")}</ul></div>`,
      field<string>(entry, "metaTitle") ?? label,
      `<meta name="description" content="${esc(field<string>(entry, "metaDescription") ?? "")}">`
    );
  };

  const routes = new Map<string, () => string>();
  for (const entry of space.entries) {
    const type = entry.sys.contentType?.sys.id;
    if (type === "story")
      routes.set(`/story/${field<string>(entry, "slug")}`, () => storyPage(entry));
    if (type === "page")
      routes.set(`/pga-of-america/${field<string>(entry, "slug")}`, () => pagePage(entry));
    if (type === "customPage") {
      routes.set(`/${field<string>(entry, "route")}/${field<string>(entry, "slug")}`, () =>
        customPage(entry)
      );
    }
    if (type === "storiesPage") routes.set("/stories", () => storiesHub(entry));
  }

  const fetchPage: PageFetch = async (rawUrl) => {
    const url = new URL(rawUrl);
    requests.push(rawUrl);
    if (url.hostname === "images.ctfassets.net" || url.hostname === "assets.ctfassets.net") {
      const asset = [...assets.values()].find((candidate) =>
        url.pathname.includes(`/${candidate.sys.id}/`)
      );
      if (!asset) return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
      const file = field<{ contentType: string }>(asset as unknown as Entry, "file");
      return { status: 200, body: PNG, contentType: file?.contentType ?? "image/png" };
    }
    if (url.origin !== origin) return null;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/robots.txt") {
      return {
        status: 200,
        body: encoder.encode("User-agent: *\nAllow: /\n"),
        contentType: "text/plain"
      };
    }
    if (path === "/_next/static/css/app.css") {
      return {
        status: 200,
        body: encoder.encode("body{font-family:sans-serif}"),
        contentType: "text/css"
      };
    }
    if (path.startsWith("/_next/static/chunks/")) {
      return {
        status: 200,
        body: encoder.encode("window.__next=1;"),
        contentType: "text/javascript"
      };
    }
    if (path === "/site.js") {
      return {
        status: 200,
        body: encoder.encode("console.log('app');"),
        contentType: "text/javascript"
      };
    }
    if (options.missing?.includes(path)) return html("not found", 404);
    if (options.gated?.includes(path)) {
      return html(
        '<!doctype html><title>Sign in</title><form><input type="password" name="password"></form>'
      );
    }
    const route = routes.get(path);
    if (route) return html(route());
    if (path === "/") return html(chrome("<h1>PGA of America</h1>", "Home"));
    return html("not found", 404);
  };

  return { fetchPage, requests, routes };
}
