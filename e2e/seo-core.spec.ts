import { request as httpRequest } from "node:http";
import { mkdirSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

const source = `http://127.0.0.1:${process.env.E2E_SEO_PORT ?? "4006"}/`;
const livePort = Number(process.env.DEV_SITES_PORT ?? 8088);
const LIVE = "https://harbor.example.com";

type Live = { status: number; headers: Record<string, string>; body: string };

function fetchLive(host: string, path: string): Promise<Live> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: livePort, path, headers: { host } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) {
            headers[name] = Array.isArray(value) ? value.join(", ") : (value ?? "");
          }
          resolve({
            status: response.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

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

async function publishEdit(page: Page, siteBase: string) {
  const publish = page.getByRole("button", { name: "Publish now", exact: true });
  await expect(async () => {
    await page.goto(`${siteBase}/edit`);
    await expect(publish).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await publish.click();
  await expect(publish).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });
}

async function still(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;

test("an imported site gets SEO by default, keeps its own tags, and takes its robots.txt from settings", async ({
  page
}, testInfo) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const siteName = `Seo core ${stamp}`;
  const host = `seo-core-${stamp}.localhost`;

  await signIn(page);
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(siteName);
  await page.getByLabel("Site address").fill(source);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  await expect(page.getByRole("heading", { name: siteName })).toBeVisible();
  const siteId = page.url().match(/\/sites\/([^/?#]+)/)?.[1] ?? "";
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

  await expect(async () => {
    expect((await fetchLive(host, "/")).status).toBe(200);
  }).toPass({ timeout: 30_000 });

  const home = await fetchLive(host, "/");
  expect(home.body).toContain("<title>Acme Harbor</title>");
  expect(home.body).toContain(
    '<meta name="description" content="Ferries, moorings, and a fish market on the quay since 1904.">'
  );
  expect(home.body).toContain('<meta property="og:title" content="Acme Harbor">');
  expect(home.body).toContain(`<meta property="og:url" content="${LIVE}/">`);
  expect(home.body).toContain('<meta name="twitter:card" content="summary">');
  expect(count(home.body, /rel="canonical"/g)).toBe(1);
  expect(home.body).toContain(`<link rel="canonical" href="${LIVE}/">`);
  expect(home.body).toContain('"@type":"WebSite"');
  expect(home.headers["x-robots-tag"]).toBe("noindex, nofollow");

  const hours = (await fetchLive(host, "/visit/hours")).body;
  expect(hours).toContain("<title>Harbor hours</title>");
  expect(hours).toContain(
    '<meta name="description" content="The harbor opens at six every morning, and the first ferry leaves for the island at seven sharp.">'
  );
  expect(hours).toContain('<meta property="og:type" content="website">');
  expect(hours).toContain(`<link rel="canonical" href="${LIVE}/visit/hours/">`);
  expect(hours).toContain('"@type":"BreadcrumbList"');

  const news = (await fetchLive(host, "/news/ferry-changes")).body;
  expect(news).toContain("<title>Ferry changes | Acme Harbor</title>");
  expect(count(news, /name="description"/g)).toBe(1);
  expect(news).toContain('content="The island ferry moves to a winter timetable."');
  expect(count(news, /rel="canonical"/g)).toBe(1);
  expect(news).toContain(`<link rel="canonical" href="${LIVE}/news/ferry-changes/">`);
  expect(count(news, /"@type":"NewsArticle"/g)).toBe(1);
  expect(count(news, /ld\+json/g)).toBe(2);

  const hidden = (await fetchLive(host, "/private")).body;
  expect(hidden).toContain('<meta name="robots" content="noindex">');
  expect(hidden).not.toContain("canonical");
  expect(hidden).not.toContain("og:url");

  const sitemap = await fetchLive(host, "/sitemap.xml");
  expect(sitemap.status).toBe(200);
  expect(sitemap.body).toContain("<urlset");
  expect(sitemap.body).not.toContain("<sitemapindex");
  expect(sitemap.body).toContain(`<loc>${LIVE}/</loc>`);
  expect(sitemap.body).toContain(`<loc>${LIVE}/visit/hours/</loc>`);
  expect(sitemap.body).toContain(`<loc>${LIVE}/news/ferry-changes/</loc>`);
  expect(sitemap.body).not.toContain("/private");

  const robots = await fetchLive(host, "/robots.txt");
  expect(robots.status).toBe(200);
  expect(robots.body).toBe(`User-agent: *\nDisallow:\n\nSitemap: ${LIVE}/sitemap.xml\n`);

  await expect(async () => {
    await page.goto(`${siteBase}/plugins/seo`);
    await expect(page.getByLabel("Origin")).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByLabel("Origin")).toHaveValue(LIVE);
  await page
    .getByLabel("Robots", { exact: true })
    .fill("User-agent: *\nDisallow: /private\nUser-agent: BadBot\nDisallow: /");
  await page.getByLabel("Twitter site").fill("@acmeharbor");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await still(page, testInfo, "seo-core-settings");

  await publishEdit(page, siteBase);
  await expect(async () => {
    const live = await fetchLive(host, "/robots.txt");
    expect(live.body).toContain("Disallow: /private");
  }).toPass({ timeout: 30_000 });
  const edited = await fetchLive(host, "/robots.txt");
  expect(edited.body).toBe(
    `User-agent: *\nDisallow: /private\n\nUser-agent: BadBot\nDisallow: /\n\nSitemap: ${LIVE}/sitemap.xml\n`
  );
  const tweeted = (await fetchLive(host, "/visit/hours")).body;
  expect(tweeted).toContain('<meta name="twitter:site" content="@acmeharbor">');
  await still(page, testInfo, "seo-core-live");
});
