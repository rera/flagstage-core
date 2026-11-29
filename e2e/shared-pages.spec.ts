import { request as httpRequest } from "node:http";

import { expect, test, type Page } from "@playwright/test";

import { siteSnapshots, type SnapshotSource } from "./source";

const corpus = `http://127.0.0.1:${process.env.E2E_CORPUS_PORT ?? "4000"}/`;

function fetchLive(host: string, path: string): Promise<{ status: number; body: string }> {
  const port = Number(process.env.DEV_SITES_PORT ?? 8088);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8")
        });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function sourceOf(siteId: string): SnapshotSource {
  const found = siteSnapshots(siteId).find((source) => source.has("_inc/header.html"));
  if (!found) throw new Error(`No extracted source for ${siteId}`);
  return found;
}

test("import extracts a shared header and preview and live highlight the current page", async ({
  page
}) => {
  const stamp = Date.now().toString(36);
  const siteName = `Grove ${stamp}`;
  const slug = `grove-${stamp}`;

  await page.goto("/sign-in");
  const signIn = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await signIn.getByLabel("Email").fill("e2e@example.com");
  await signIn.getByLabel("Password").fill("e2e-password-e2e-password");
  await signIn.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);

  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(siteName);
  await page.getByLabel("Site address").fill(corpus);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  await expect(page.getByRole("heading", { name: siteName })).toBeVisible();
  await revealNav(page);
  await page.getByRole("link", { name: "Make changes", exact: true }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Go live" })).toBeVisible();
  }).toPass({ timeout: 60_000 });

  const siteId = page.url().match(/\/sites\/([^/]+)\/edit/)?.[1];
  expect(siteId).toBeTruthy();
  const src = sourceOf(siteId ?? "");
  const include = src.read("_inc/header.html");
  expect(include).toContain("Grove header");
  expect(include).toContain('<a href="/visit">');
  expect(include).not.toContain("aria-current");
  const homeSource = src.read("index.html");
  expect(homeSource).toContain('<!--#include virtual="/_inc/header.html" active="/" -->');
  expect(homeSource).not.toContain("Grove header");
  const storySource = src.read("stories/01/index.html");
  expect(storySource).toContain('<!--#include virtual="/_inc/header.html" active="/news" -->');
  expect(src.has("_templates/article.html")).toBe(true);
  expect(src.has("_templates/listing.html")).toBe(true);
  expect(src.has("_templates/page.html")).toBe(true);
  const skill = src.read(".flagstage/skills/site/SKILL.md");
  expect(skill).toContain("Grove header");
  expect(skill).toContain("Prefer an include when the same block is on many pages.");
  expect(skill).toContain("find_pages");
  expect(src.has(".flagstage/drift.json")).toBe(true);
  expect(src.has(".flagstage/listings.json")).toBe(false);
  const plugins = JSON.parse(src.read(".flagstage/plugins.json")) as {
    plugins: Record<string, { enabled?: boolean; source?: string }>;
  };
  expect(plugins.plugins.pagination).toMatchObject({ enabled: true, source: "import" });

  const home = await page.request.get(`/sites/${siteId}/live`);
  expect(home.ok()).toBe(true);
  const homeHtml = await home.text();
  expect(homeHtml).toContain("Grove header");
  expect(homeHtml).toContain('<a href="/" class="active" aria-current="page">');
  expect(homeHtml).not.toContain('<a href="/visit" class="active"');
  expect(homeHtml).not.toContain("<!--#include");
  expect(homeHtml).not.toContain("{{title}}");
  expect(homeHtml).not.toContain("Never hand-edit");
  expect(homeHtml).not.toContain("find_pages");

  const visit = await page.request.get(`/sites/${siteId}/live/visit`);
  expect(visit.ok()).toBe(true);
  const visitHtml = await visit.text();
  expect(visitHtml).toContain('<a href="/visit" class="active" aria-current="page">');
  expect(visitHtml).not.toContain('<a href="/" class="active"');
  expect(visitHtml).not.toContain("<!--#include");

  const story = await page.request.get(`/sites/${siteId}/live/stories/01`);
  expect(story.ok()).toBe(true);
  const storyHtml = await story.text();
  expect(storyHtml).toContain('<a href="/news" class="active" aria-current="page">');
  expect(storyHtml).toContain("Story 01 tells one visit to the grove.");
  expect(storyHtml).not.toContain("<!--#include");

  const news = await page.request.get(`/sites/${siteId}/live/news`);
  expect(news.ok()).toBe(true);
  const newsHtml = await news.text();
  expect(newsHtml).toContain('<a href="/news" class="active" aria-current="page">');
  expectListing(newsHtml, {
    items: ["/stories/30/", "/stories/29/", "/stories/07/"],
    absent: "/stories/06/",
    prev: null,
    next: "/news/page/2/"
  });
  const older = await page.request.get(`/sites/${siteId}/live/news/page/2`);
  expect(older.ok()).toBe(true);
  expectListing(await older.text(), {
    items: ["/stories/06/", "/stories/01/"],
    absent: "/stories/07/",
    prev: "/news/",
    next: null
  });
  const tag = await page.request.get(`/sites/${siteId}/live/tags/grove`);
  expect(tag.ok()).toBe(true);
  expectListing(await tag.text(), {
    items: ["/stories/30/", "/stories/29/", "/stories/07/"],
    absent: "/stories/06/",
    prev: null,
    next: "/tags/grove/page/2/"
  });

  for (const hidden of [
    "_inc/header.html",
    "_templates/article.html",
    ".flagstage/skills/site/SKILL.md"
  ]) {
    const hiddenResponse = await page.request.get(`/sites/${siteId}/live/${hidden}`);
    expect(hiddenResponse.status()).toBe(404);
  }

  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.");

  await expect(async () => {
    const liveHome = await fetchLive(`${slug}.localhost`, "/");
    expect(liveHome.status).toBe(200);
    expect(liveHome.body).toContain("Grove header");
    expect(liveHome.body).toContain('<a href="/" class="active" aria-current="page">');
    expect(liveHome.body).not.toContain("<!--#include");
    const liveVisit = await fetchLive(`${slug}.localhost`, "/visit");
    expect(liveVisit.status).toBe(200);
    expect(liveVisit.body).toContain('<a href="/visit" class="active" aria-current="page">');
    expect(liveVisit.body).not.toContain('<a href="/" class="active"');
    expect(liveVisit.body).not.toContain("<!--#include");
    const liveNews = await fetchLive(`${slug}.localhost`, "/news/");
    expect(liveNews.status).toBe(200);
    expectListing(liveNews.body, {
      items: ["/stories/30/", "/stories/07/"],
      absent: "/stories/06/",
      prev: null,
      next: "/news/page/2/"
    });
    const liveOlder = await fetchLive(`${slug}.localhost`, "/news/page/2/");
    expect(liveOlder.status).toBe(200);
    expectListing(liveOlder.body, {
      items: ["/stories/06/", "/stories/01/"],
      absent: "/stories/07/",
      prev: "/news/",
      next: null
    });
    const liveTag = await fetchLive(`${slug}.localhost`, "/tags/grove/");
    expect(liveTag.status).toBe(200);
    expectListing(liveTag.body, {
      items: ["/stories/30/", "/stories/07/"],
      absent: "/stories/06/",
      prev: null,
      next: "/tags/grove/page/2/"
    });
  }).toPass();
});

function expectListing(
  body: string,
  expected: { items: string[]; absent: string; prev: string | null; next: string | null }
) {
  expect(body).toContain("Grove header");
  expect(body).toContain("Grove footer");
  expect(body).not.toContain("<!--#include");
  expect(body).not.toContain("Card ");
  let previous = -1;
  for (const href of expected.items) {
    const at = body.indexOf(`href="${href}"`);
    expect(at).toBeGreaterThan(previous);
    previous = at;
  }
  expect(body).not.toContain(`href="${expected.absent}"`);
  if (expected.prev) expect(body).toContain(`rel="prev" href="${expected.prev}"`);
  else expect(body).not.toContain('rel="prev"');
  if (expected.next) expect(body).toContain(`rel="next" href="${expected.next}"`);
  else expect(body).not.toContain('rel="next"');
}

async function revealNav(page: Page) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
}
