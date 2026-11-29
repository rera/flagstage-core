import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";

import { expect, test, type Page } from "@playwright/test";

import { siteSnapshots } from "./source";

const port = Number(process.env.E2E_MEASURED_PORT ?? "4010");
const origin = `http://127.0.0.1:${port}/`;
const livePort = process.env.DEV_SITES_PORT ?? "8088";
const total = 25;
const size = 10;

const id = (n: number) => String(n).padStart(2, "0");
const day = (n: number) => new Date(Date.UTC(2024, 0, n)).toISOString().slice(0, 10);

function shell(title: string, main: string, head = ""): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body><header class="site-header">Measured header <a href="/">Home</a> <a href="/news/">News</a> <a href="/about/">About</a></header>${main}<footer class="site-footer">Measured footer for every page.</footer></body></html>`;
}

function card(n: number): string {
  return `<article class="story-card"><h2><a href="/story/${id(n)}/">Story ${id(n)}</a></h2><p class="dek">Deck ${id(n)}</p></article>`;
}

function listPage(number: number): string {
  const high = total - (number - 1) * size;
  const items: string[] = [];
  for (let n = high; n > Math.max(0, high - size); n -= 1) items.push(card(n));
  const count = Math.ceil(total / size);
  const href = (n: number) => (n === 1 ? "/news/" : `/news/page/${n}/`);
  const older =
    number < count ? `<a class="prev" rel="prev" href="${href(number + 1)}">Older</a>` : "";
  const newer = number > 1 ? `<a class="next" rel="next" href="${href(number - 1)}">Newer</a>` : "";
  return shell(
    "News",
    `<main><h1>News</h1>${items.join("")}<nav class="page-nav">${older}${newer}</nav></main>`
  );
}

function serve(): Server {
  return createServer((req, res) => {
    const raw = new URL(req.url ?? "/", origin).pathname;
    const path = raw === "/" || raw.endsWith("/") ? raw : `${raw}/`;
    const send = (status: number, body: string) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    };
    if (path === "/")
      return send(
        200,
        shell("Home", `<main><h1>Home</h1><p><a href="/news/">Read the news</a></p></main>`)
      );
    if (path === "/about/")
      return send(200, shell("About", `<main><h1>About</h1><p>About the paper.</p></main>`));
    if (path === "/news/") return send(200, listPage(1));
    const paged = /^\/news\/page\/(\d+)\/$/.exec(path);
    if (paged && Number(paged[1]) >= 2 && Number(paged[1]) <= Math.ceil(total / size)) {
      return send(200, listPage(Number(paged[1])));
    }
    const story = /^\/story\/(\d\d)\/$/.exec(path);
    if (story) {
      const n = Number(story[1]);
      const ld = JSON.stringify({
        "@type": "NewsArticle",
        headline: `Story ${story[1]}`,
        datePublished: day(n),
        articleSection: "Newsroom"
      });
      return send(
        200,
        shell(
          `Story ${story[1]}`,
          `<main><article><h1>Story ${story[1]}</h1><p>Story ${story[1]} is told here.</p></article></main>`,
          `<script type="application/ld+json">${ld}</script>`
        )
      );
    }
    return send(404, "not found");
  });
}

let server: Server;
test.beforeAll(async () => {
  server = serve();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
});
test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

async function revealNav(page: Page) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
}

async function still(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

test("an import measures the site's own list pages and the Pagination plugin keeps their pages", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const slug = `measured-${stamp}`;
  const live = `http://${slug}.localhost:${livePort}`;

  await signIn(page);
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(`Measured ${stamp}`);
  await page.getByLabel("Site address").fill(origin);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  const siteId = page.url().match(/\/sites\/([^/?#]+)/)?.[1];
  expect(siteId).toBeTruthy();
  const siteBase = `/a/parks/sites/${siteId}`;

  await revealNav(page);
  await page.getByRole("link", { name: "Make changes", exact: true }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Go live" })).toBeVisible();
  }).toPass({ timeout: 90_000 });
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });

  const found = siteSnapshots(siteId ?? "").find((source) => source.has(".flagstage/plugins.json"));
  expect(found).toBeTruthy();
  expect(found?.has(".flagstage/listings.json")).toBe(false);
  expect(found?.has("news/page/2/index.html")).toBe(false);
  const config = JSON.parse(found?.read(".flagstage/plugins.json") ?? "{}") as {
    plugins: {
      pagination: { enabled: boolean; source: string; settings: Record<string, unknown> };
    };
  };
  expect(config.plugins.pagination).toMatchObject({
    enabled: true,
    source: "import",
    settings: { pageSize: size, numbering: "fresh", urlScheme: "path" }
  });

  await page.waitForLoadState("networkidle");
  await expect(async () => {
    await page.goto(`${siteBase}/plugins/pagination`);
    await expect(page.getByLabel("Page size")).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByLabel("Page size")).toHaveValue(String(size));
  await expect(page.getByLabel("Numbering")).toHaveValue("fresh");
  await expect(page.getByLabel("URL scheme")).toHaveValue("path");
  await expect(page.getByLabel("Groups")).toHaveValue(/"base": "\/news"/);
  await still(page, testInfo, "measured-lists-pagination-settings");

  const landing = await page.request.get(`${live}/news/`);
  expect(landing.status()).toBe(200);
  const landingHtml = await landing.text();
  expect(landingHtml).toContain("Measured header");
  expect(landingHtml).toContain("Measured footer");
  expect(landingHtml).not.toContain("<!--#");
  expect(landingHtml).toContain('href="/story/25/"');
  expect(landingHtml).toContain('href="/story/16/"');
  expect(landingHtml).not.toContain('href="/story/15/"');
  expect(landingHtml).toContain('rel="next" href="/news/page/2/">Older</a>');

  const last = await page.request.get(`${live}/news/page/3/`);
  expect(last.status()).toBe(200);
  const lastHtml = await last.text();
  expect(lastHtml).toContain('href="/story/05/"');
  expect(lastHtml).toContain('href="/story/01/"');
  expect(lastHtml).not.toContain('href="/story/06/"');
  expect(lastHtml).toContain('rel="prev" href="/news/page/2/">Newer</a>');

  await page.goto(`${live}/news/page/2/`);
  await expect(page.getByRole("link", { name: "Story 15" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Story 06" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Story 16" })).toHaveCount(0);
  await still(page, testInfo, "measured-lists-live-page-2");
  await page.getByRole("link", { name: "Older" }).click();
  await expect(page).toHaveURL(/\/news\/page\/3\/$/);
  await expect(page.getByRole("link", { name: "Story 01" })).toBeVisible();
});
