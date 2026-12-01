import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

const port = process.env.E2E_PORT ?? "3100";
const fixturePort = process.env.E2E_FIXTURE_PORT ?? "3999";
const ownDatabase = !process.env.DATABASE_URL;
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://flagstage:flagstage@127.0.0.1:54329/flagstage";
const storageDir = process.env.FS_STORAGE_DIR ?? "/tmp/flagstage-e2e-storage";

const header = "<header>Park header</header>\n";
// The preload exists so the crawler stores the include fragment next to the page.
const html = `<!doctype html><html><head><title>Parks</title></head><body>
<!--#include virtual="/_inc/header.html" -->
<h1>Parks</h1>
<p>Welcome to the parks.</p>
<link rel="preload" href="/_inc/header.html" as="fetch">
</body></html>`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dockerArgs() {
  const probe = spawnSync("docker", ["info"], { stdio: "ignore" });
  if (probe.status === 0) return ["docker"];
  return ["sudo", "docker"];
}

const docker = dockerArgs();

function run(args) {
  const result = spawnSync(args[0], args.slice(1), { stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`${args.join(" ")} failed`);
    process.exit(result.status ?? 1);
  }
}

async function ensurePostgres() {
  if (!ownDatabase) return;
  const inspect = spawnSync(
    docker[0],
    [...docker.slice(1), "inspect", "-f", "{{.State.Running}}", "flagstage-e2e-pg"],
    {
      encoding: "utf8"
    }
  );
  if (inspect.status !== 0) {
    run([
      ...docker,
      "run",
      "-d",
      "--name",
      "flagstage-e2e-pg",
      "-e",
      "POSTGRES_USER=flagstage",
      "-e",
      "POSTGRES_PASSWORD=flagstage",
      "-e",
      "POSTGRES_DB=flagstage",
      "-p",
      "127.0.0.1:54329:5432",
      "postgres:17-alpine"
    ]);
  } else if (inspect.stdout.trim() !== "true") {
    run([...docker, "start", "flagstage-e2e-pg"]);
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const ready = spawnSync(
      docker[0],
      [
        ...docker.slice(1),
        "exec",
        "flagstage-e2e-pg",
        "pg_isready",
        "-U",
        "flagstage",
        "-d",
        "flagstage"
      ],
      { stdio: "ignore" }
    );
    if (ready.status === 0) break;
    if (attempt === 29) {
      console.error("Postgres did not become ready.");
      process.exit(1);
    }
    await sleep(1000);
  }
  run([
    ...docker,
    "exec",
    "flagstage-e2e-pg",
    "psql",
    "-U",
    "flagstage",
    "-d",
    "postgres",
    "-c",
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'flagstage' AND pid <> pg_backend_pid();"
  ]);
  spawnSync(
    docker[0],
    [
      ...docker.slice(1),
      "exec",
      "flagstage-e2e-pg",
      "dropdb",
      "-U",
      "flagstage",
      "--if-exists",
      "flagstage"
    ],
    {
      stdio: "inherit"
    }
  );
  run([...docker, "exec", "flagstage-e2e-pg", "createdb", "-U", "flagstage", "flagstage"]);
}

await ensurePostgres();
mkdirSync(storageDir, { recursive: true });

const fixture = createServer((_req, res) => {
  const path = new URL(_req.url ?? "/", "http://127.0.0.1").pathname;
  if (path === "/_inc/header.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(header);
    return;
  }
  if (path.startsWith("/api/scores/")) {
    const ok =
      _req.headers.origin === "https://www.example.com" &&
      _req.headers["x-api-key"] === "e2e-admin-key";
    res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        ok ? { event: path.split("/").pop(), results: ["Item A"] } : { error: "forbidden" }
      )
    );
    return;
  }
  if (path !== "/") {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
});
await new Promise((resolve) => fixture.listen(Number(fixturePort), "127.0.0.1", resolve));

const corpusPort = process.env.E2E_CORPUS_PORT ?? "4000";
const corpusNav = [
  ["/", "Home"],
  ["/news", "News"],
  ["/visit", "Visit"],
  ["/about", "About"],
  ["/hours", "Hours"],
  ["/membership", "Membership"],
  ["/contact", "Contact"],
  ["/events", "Events"]
];
const corpusStories = Array.from({ length: 30 }, (_item, index) =>
  String(index + 1).padStart(2, "0")
);

function storyDate(day) {
  return new Date(Date.UTC(2020, 0, day)).toISOString().slice(0, 10);
}

function corpusHeader(active) {
  const links = corpusNav
    .map(([href, label]) =>
      href === active
        ? `<a href="${href}" class="active" aria-current="page">${label}</a>`
        : `<a href="${href}">${label}</a>`
    )
    .join("");
  return `<header class="site-header">Grove header<nav class="site-nav">${links}</nav></header>`;
}

const corpusFooter = `<footer class="site-footer">Grove footer for every page.</footer>`;

function corpusPage(title, active, main, head = "") {
  return `<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body>${corpusHeader(active)}${main}${corpusFooter}</body></html>`;
}

function corpusCards() {
  return corpusStories
    .map(
      (id) => `<article><h2>Card ${id}</h2><a href="/stories/${id}">Read story ${id}</a></article>`
    )
    .join("");
}

const corpusPages = new Map();
corpusPages.set("/", corpusPage("Home", "/", `<main><h1>Home</h1>${corpusCards()}</main>`));
corpusPages.set("/news", corpusPage("News", "/news", `<main><h1>News</h1>${corpusCards()}</main>`));
for (const id of corpusStories) {
  const data = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: `Story ${id}`,
    datePublished: storyDate(Number(id)),
    articleSection: "Stories",
    keywords: ["grove"],
    description: `Story ${id} tells one visit to the grove.`
  });
  corpusPages.set(
    `/stories/${id}`,
    corpusPage(
      `Story ${id}`,
      "/news",
      `<main><article><h1>Story ${id}</h1><p>Story ${id} tells one visit to the grove.</p></article></main>`,
      `<script type="application/ld+json">${data}</script>`
    )
  );
}
for (const name of ["visit", "about", "hours", "membership", "contact"]) {
  const title = name.charAt(0).toUpperCase() + name.slice(1);
  corpusPages.set(
    `/${name}`,
    corpusPage(
      title,
      `/${name}`,
      `<main><h1>${title}</h1><p>${title} intro for this grove page.</p><p>Second paragraph for ${title}.</p></main>`
    )
  );
}
corpusPages.set(
  "/events",
  corpusPage(
    "Events",
    "/events",
    `<main><table><tr><th>Event</th><th>Day</th></tr><tr><td>Concert on Friday</td><td>Friday</td></tr></table></main>`
  )
);

const corpus = createServer((_req, res) => {
  const path = new URL(_req.url ?? "/", "http://127.0.0.1").pathname.replace(/\/+$/, "") || "/";
  const body = corpusPages.get(path);
  if (!body) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
});
await new Promise((resolve) => corpus.listen(Number(corpusPort), "127.0.0.1", resolve));

const wpPort = process.env.E2E_WP_PORT ?? "4001";
const wpHeader = `<header class="site-header"><p>Pine and Harbor outfitters</p><nav class="site-nav"><a href="/">Home</a><a href="/jackets">Jackets</a><a href="/boots">Boots</a><a href="/coats">Coats</a><a href="/visit">Visit</a></nav></header>`;

function wpFooter(year) {
  return `<footer class="site-footer"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/contact">Contact</a><p>Copyright ${year}</p></footer>`;
}

function wpPage(title, main, year = "2026") {
  return `<!doctype html><html><head><title>${title}</title></head><body>${wpHeader}<main>${main}</main>${wpFooter(year)}</body></html>`;
}

const wpPages = new Map([
  ["/", wpPage("Home", "<h1>Home</h1><p>Welcome to the outfitters.</p>")],
  [
    "/jackets",
    wpPage(
      "Women's jackets",
      "<h1>Women's jackets</h1><p>A size chart for this jacket.</p>",
      "2025"
    )
  ],
  ["/boots", wpPage("Boots", "<article><h1>Boots</h1><p>A boot for the trail.</p></article>")],
  ["/coats", wpPage("Coats", "<article><h1>Coats</h1><p>A coat for the harbor.</p></article>")],
  [
    "/visit",
    wpPage(
      "Visit us",
      "<h1>Visit us</h1><p>The shop is on the harbor.</p><p>Hours are posted at the door.</p>"
    )
  ]
]);

const wordpress = createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname.replace(/\/+$/, "") || "/";
  if (path === "/wp-json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "Pine and Harbor", namespaces: ["wp/v2"] }));
    return;
  }
  const body = wpPages.get(path);
  if (!body) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  await sleep(3000);
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
});
await new Promise((resolve) => wordpress.listen(Number(wpPort), "127.0.0.1", resolve));

const contentfulPort = process.env.E2E_CONTENTFUL_PORT ?? "4002";
const storiesPort = process.env.E2E_STORIES_PORT ?? "4004";
const storyCount = 30;
const storyDay = (n) => new Date(Date.UTC(2024, 0, n)).toISOString().slice(0, 10);
const gtmSnippet = `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-E2E1234');</script>`;

function storiesPage(title, body, head = "") {
  return `<!doctype html><html lang="en"><head><title>${title}</title>${gtmSnippet}${head}</head><body><header>Stories header <a href="/">Home</a> <a href="/stories/all">All stories</a> <a href="/watch">Watch</a></header>${body}<footer>Stories footer</footer></body></html>`;
}

function storyLinks(from, to) {
  const rows = [];
  for (let n = to; n >= from; n -= 1) {
    const id = String(n).padStart(2, "0");
    rows.push(
      `<li><a href="/story/${id}">Story ${id}</a> <time datetime="${storyDay(n)}">${storyDay(n)}</time></li>`
    );
  }
  return rows.join("");
}

const stories = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const send = (status, body, type = "text/html; charset=utf-8") => {
    res.writeHead(status, { "content-type": type });
    res.end(body);
  };
  if (url.pathname === "/") {
    return send(
      200,
      storiesPage(
        "Stories home",
        `<main><h1>Stories home</h1><nav aria-label="Archive"><ul>${storyLinks(1, storyCount)}</ul></nav></main>`
      )
    );
  }
  if (url.pathname === "/stories/all") {
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? "0") || 0);
    const high = storyCount - offset;
    const pager = [1, 2, 3]
      .map((n) => `<a href="/stories/all${n === 1 ? "" : `?offset=${(n - 1) * 12}`}">${n}</a>`)
      .join("");
    return send(
      200,
      storiesPage(
        "All stories",
        `<main><h1>All stories</h1><ul>${storyLinks(Math.max(1, high - 11), high)}</ul><nav class="pagination">${pager}</nav></main>`
      )
    );
  }
  const story = /^\/story\/(\d\d)$/.exec(url.pathname);
  if (story) {
    const n = Number(story[1]);
    const ld = JSON.stringify({
      "@type": "NewsArticle",
      headline: `Story ${story[1]}`,
      datePublished: storyDay(n)
    });
    return send(
      200,
      storiesPage(
        `Story ${story[1]}`,
        `<main><article><h1>Story ${story[1]}</h1><p>Story ${story[1]} tells one visit.</p></article></main>`,
        `<script type="application/ld+json">${ld}</script>`
      )
    );
  }
  if (url.pathname === "/watch") {
    return send(
      200,
      storiesPage(
        "Watch",
        `<main><h1>Watch</h1><p>The venue tour.</p><iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="Venue tour" allowfullscreen></iframe></main>`
      )
    );
  }
  return send(404, "not found", "text/plain");
});
await new Promise((resolve) => stories.listen(Number(storiesPort), "127.0.0.1", resolve));

const imagesPort = process.env.E2E_IMAGES_PORT ?? "4005";
const sharp = createRequire(join(process.cwd(), "packages/publish/package.json"))("sharp");

async function photo(width, height, background) {
  return sharp({ create: { width, height, channels: 3, background } })
    .jpeg({ quality: 85 })
    .toBuffer();
}

const photos = new Map([
  ["/img/harbor-wide.jpg", await photo(1600, 900, { r: 30, g: 90, b: 140 })],
  ["/img/dock.jpg", await photo(1000, 600, { r: 140, g: 90, b: 30 })],
  ["/img/buoy-480.jpg", await photo(480, 300, { r: 200, g: 40, b: 40 })],
  ["/img/buoy-960.jpg", await photo(960, 600, { r: 210, g: 50, b: 50 })]
]);

function imagesPage(title, main) {
  return `<!doctype html><html lang="en"><head><title>${title}</title></head><body><header><a href="/">Harbor images</a> <a href="/gallery">Gallery</a></header>${main}<footer>Harbor footer</footer></body></html>`;
}

// A site written before responsive images: plain img tags, one page with its own srcset, one image opted out.
const imagesPages = new Map([
  [
    "/",
    imagesPage(
      "Harbor images",
      `<main><h1>Harbor images</h1><img src="/img/harbor-wide.jpg" alt="The harbor at dawn"><p>Boats come in early.</p><img src="/img/dock.jpg" alt="The dock"><img data-flagstage-image="off" src="/img/dock.jpg" alt="The dock, as shot"></main>`
    )
  ],
  [
    "/gallery",
    imagesPage(
      "Gallery",
      `<main><h1>Gallery</h1><img src="/img/buoy-960.jpg" srcset="/img/buoy-480.jpg 480w, /img/buoy-960.jpg 960w" sizes="100vw" alt="A buoy" width="960" height="600"></main>`
    )
  ]
]);

const images = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname.replace(/(.)\/+$/, "$1");
  const picture = photos.get(path);
  if (picture) {
    res.writeHead(200, { "content-type": "image/jpeg" });
    res.end(picture);
    return;
  }
  if (path === "/sitemap.xml") {
    res.writeHead(200, { "content-type": "application/xml" });
    res.end(
      `<urlset>${[...imagesPages.keys()].map((key) => `<url><loc>http://127.0.0.1:${imagesPort}${key}</loc></url>`).join("")}</urlset>`
    );
    return;
  }
  const body = imagesPages.get(path);
  if (!body) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
});
await new Promise((resolve) => images.listen(Number(imagesPort), "127.0.0.1", resolve));

const seoPort = process.env.E2E_SEO_PORT ?? "4007";
const seoLive = "https://harbor.example.com";
const seoLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "NewsArticle",
  headline: "Ferry timetable changes",
  datePublished: "2026-03-01"
});

function seoPage(head, main) {
  return `<!doctype html><html lang="en"><head>${head}</head><body><header><a href="/">Harbor</a> <a href="/visit/hours">Hours</a> <a href="/news/ferry-changes">News</a> <a href="/private">Private</a></header>${main}<footer>Harbor footer</footer></body></html>`;
}

// A site written before SEO was a default. The home page names its live address, one page has every tag of its own, one has none, and one is hidden from search.
const seoPages = new Map([
  [
    "/",
    seoPage(
      `<title>Acme Harbor</title><link rel="canonical" href="${seoLive}/">`,
      `<main><h1>Acme Harbor</h1><p>Ferries, moorings, and a fish market on the quay since 1904.</p></main>`
    )
  ],
  [
    "/visit/hours",
    seoPage(
      "",
      `<main><h1>Harbor hours</h1><p>The harbor opens at six every morning, and the first ferry leaves for the island at seven sharp.</p></main>`
    )
  ],
  [
    "/news/ferry-changes",
    seoPage(
      `<title>Ferry changes | Acme Harbor</title><meta name="description" content="The island ferry moves to a winter timetable."><link rel="canonical" href="${seoLive}/news/ferry-changes/"><meta property="og:type" content="article"><meta property="article:published_time" content="2026-03-01">\n<script type="application/ld+json">${seoLd}</script>`,
      `<main><article><h1>Ferry timetable changes</h1><p>From March the island ferry leaves one hour later on weekdays, and twice on Saturdays.</p></article></main>`
    )
  ],
  [
    "/private",
    seoPage(
      '<title>Private</title><meta name="robots" content="noindex">',
      `<main><h1>Private</h1><p>Staff only notes, kept out of search engines on purpose.</p></main>`
    )
  ]
]);

const seoSource = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname.replace(/(.)\/+$/, "$1");
  if (path === "/sitemap.xml") {
    res.writeHead(200, { "content-type": "application/xml" });
    res.end(
      `<urlset>${[...seoPages.keys()].map((key) => `<url><loc>http://127.0.0.1:${seoPort}${key}</loc></url>`).join("")}</urlset>`
    );
    return;
  }
  const body = seoPages.get(path);
  if (!body) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
});
await new Promise((resolve) => seoSource.listen(Number(seoPort), "127.0.0.1", resolve));

const embedsPort = process.env.E2E_EMBEDS_PORT ?? "4006";

const thumbs = new Map([
  ["/thumb/youtube.jpg", await photo(320, 180, { r: 200, g: 30, b: 30 })],
  ["/thumb/vimeo.jpg", await photo(320, 180, { r: 30, g: 160, b: 200 })],
  ["/thumb/spotify.jpg", await photo(320, 180, { r: 30, g: 200, b: 90 })]
]);

const embedFrame = (src) => `<iframe src="${src}" width="480" height="270"></iframe>`;

// Stands in for the video services' oEmbed endpoints. Publish reaches it through FLAGSTAGE_OEMBED_API_BASE.
const oembedAnswers = {
  youtube: {
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ": {
      type: "video",
      title: "Venue tour",
      provider_name: "YouTube",
      width: 480,
      height: 270,
      thumbnail_url: `http://127.0.0.1:${embedsPort}/thumb/youtube.jpg`,
      thumbnail_width: 320,
      thumbnail_height: 180,
      html: embedFrame("https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed")
    }
  },
  vimeo: {
    "https://vimeo.com/123456789": {
      type: "video",
      title: "Harbor reel",
      provider_name: "Vimeo",
      width: 480,
      height: 270,
      thumbnail_url: `http://127.0.0.1:${embedsPort}/thumb/vimeo.jpg`,
      thumbnail_width: 320,
      thumbnail_height: 180,
      html: embedFrame("https://player.vimeo.com/video/123456789?h=abcdef1234")
    }
  },
  spotify: {
    "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC": {
      type: "rich",
      title: "Quiet Trail",
      provider_name: "Spotify",
      width: 456,
      height: 152,
      thumbnail_url: `http://127.0.0.1:${embedsPort}/thumb/spotify.jpg`,
      thumbnail_width: 320,
      thumbnail_height: 180,
      html: embedFrame("https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC")
    }
  }
};

const embedsHome = `<!doctype html><html lang="en"><head><title>Harbor talks</title></head><body><header><a href="/">Harbor talks</a></header><main><h1>Harbor talks</h1>
<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="Venue tour" allowfullscreen></iframe>
<iframe width="560" height="315" src="https://player.vimeo.com/video/123456789" allowfullscreen></iframe>
<iframe width="560" height="152" src="https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC"></iframe>
<iframe width="560" height="315" src="https://www.youtube.com/embed/aaaaaaaaaaa" title="Old clip" allowfullscreen></iframe>
<iframe width="560" height="315" src="https://maps.example.com/embed/harbor" title="Harbor map"></iframe>
</main><footer>Talks footer</footer></body></html>`;

const embeds = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const thumb = thumbs.get(url.pathname);
  if (thumb) {
    res.writeHead(200, { "content-type": "image/jpeg" });
    res.end(thumb);
    return;
  }
  const service = /^\/oembed\/([a-z]+)$/.exec(url.pathname)?.[1];
  if (service) {
    const answer = oembedAnswers[service]?.[url.searchParams.get("url") ?? ""];
    res.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ?? { error: "not found" }));
    return;
  }
  if (url.pathname === "/sitemap.xml") {
    res.writeHead(200, { "content-type": "application/xml" });
    res.end(`<urlset><url><loc>http://127.0.0.1:${embedsPort}/</loc></url></urlset>`);
    return;
  }
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(embedsHome);
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});
await new Promise((resolve) => embeds.listen(Number(embedsPort), "127.0.0.1", resolve));

const renderPort = process.env.E2E_RENDER_PORT ?? "4020";
const renderShell = `<!doctype html><html lang="en"><head><title>Harbor tides</title></head><body><main id="app">Loading tides</main><script src="/tides.js"></script></body></html>`;
const renderScript = `fetch("/api/tides")
  .then((response) => response.json())
  .then((rows) => {
    document.getElementById("app").innerHTML = "<h1>Tide table</h1>" + rows.map((row) => "<p>" + row + "</p>").join("");
  });`;

const rendered = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (path === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(renderShell);
    return;
  }
  if (path === "/tides.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(renderScript);
    return;
  }
  if (path === "/api/tides") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(["High tide 06:14", "Low tide 12:40"]));
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});
await new Promise((resolve) => rendered.listen(Number(renderPort), "127.0.0.1", resolve));

const env = {
  ...process.env,
  FLAGSTAGE_CONTENTFUL_API_BASE: `http://127.0.0.1:${contentfulPort}`,
  FLAGSTAGE_ALLOW_PRIVATE_FETCH: "1",
  // CI runners cannot always create the user namespaces Chromium's sandbox needs.
  IMPORT_RENDER_NO_SANDBOX: "1",
  FLAGSTAGE_OEMBED_API_BASE: `http://127.0.0.1:${embedsPort}`,
  PATH: `${join(process.cwd(), "e2e/bin")}${delimiter}${process.env.PATH ?? ""}`,
  DATABASE_URL: databaseUrl,
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "local-dev-secret-that-is-long-enough",
  APP_URL: `http://127.0.0.1:${port}`,
  STORAGE_DRIVER: "fs",
  FS_STORAGE_DIR: storageDir,
  HOSTMAP_DRIVER: "fs",
  DEV_SITES_PORT: "8088",
  DOMAINS_DRIVER: "none",
  EMAIL_PASSWORD_ENABLED: "1",
  E2E_EMAIL: "e2e@example.com",
  E2E_PASSWORD: "e2e-password-e2e-password",
  FLAGSTAGE_CONFIG: join(process.cwd(), "flagstage.e2e.config.json"),
  FLAGSTAGE_ALGOLIA_ENDPOINTS: `http://127.0.0.1:${process.env.E2E_ALGOLIA_PORT ?? "4010"}`,
  NODE_ENV: "development",
  FLAGSTAGE_E2E: "1",
  LOG_LEVEL: "info",
  NEXT_TELEMETRY_DISABLED: "1"
};

const children = [];
function start(command, args) {
  const child = spawn(command, args, { env, stdio: "inherit" });
  children.push(child);
  child.on("exit", (code, signal) => {
    if (signal === "SIGTERM" || code === 0) return;
    console.error(`${command} exited ${code ?? signal}`);
    shutdown(code ?? 1);
  });
}

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  fixture.close();
  corpus.close();
  stories.close();
  images.close();
  seoSource.close();
  embeds.close();
  rendered.close();
  wordpress.close();
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 500);
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));

// A runner that is killed outright never sends a signal, and this process and the dev server it
// started would keep running with the database the next run is about to drop. The runner passes
// its process id so this process can notice it is gone and stop.
const runner = Number(process.argv[2]);
if (Number.isInteger(runner) && runner > 0) {
  setInterval(() => {
    try {
      process.kill(runner, 0);
    } catch {
      shutdown(0);
    }
  }, 1000).unref();
}

const prepared = spawnSync(
  "pnpm",
  ["--filter", "@flagstage/auth", "exec", "tsx", "scripts/e2e-prepare.ts"],
  { env, stdio: "inherit" }
);
if (prepared.status !== 0) process.exit(prepared.status ?? 1);

start("node", ["--import", "tsx", "e2e/contentful-mock.ts"]);
start("node", ["script/dev-sites.mjs"]);
start("pnpm", [
  "--filter",
  "@flagstage/web",
  "exec",
  "next",
  "dev",
  "--port",
  port,
  "--hostname",
  "127.0.0.1"
]);
