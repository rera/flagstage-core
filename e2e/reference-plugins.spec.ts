import { mkdirSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

const stories = `http://127.0.0.1:${process.env.E2E_STORIES_PORT ?? "4004"}/`;
const livePort = process.env.DEV_SITES_PORT ?? "8088";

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

test("an import hands a pager, a video, and tags to their plugins, and the live site uses them", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const siteName = `Stories ${stamp}`;
  const slug = `stories-${stamp}`;
  const live = `http://${slug}.localhost:${livePort}`;

  await signIn(page);
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(siteName);
  await page.getByLabel("Site address").fill(stories);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  await expect(page.getByRole("heading", { name: siteName })).toBeVisible();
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

  await page.waitForLoadState("networkidle");
  await expect(async () => {
    await page.goto(`${siteBase}/plugins`);
    await expect(page.getByRole("heading", { name: "Plugins", level: 2 })).toBeVisible({
      timeout: 5000
    });
  }).toPass({ timeout: 30_000 });
  for (const label of ["Pagination", "Embeds", "Tags"]) {
    const row = page.getByRole("listitem").filter({ hasText: label });
    await expect(row.getByText("On", { exact: true })).toBeVisible();
    await expect(row.getByText(/Set up during import/)).toBeVisible();
  }
  await still(page, testInfo, "reference-plugins-list");

  await page.goto(`${siteBase}/plugins/pagination`);
  await expect(page.getByLabel("URL scheme")).toHaveValue("offset");
  await expect(page.getByLabel("Page size")).toHaveValue("12");
  await expect(page.getByLabel("Mode")).toHaveValue("numbered");
  await expect(page.getByLabel("Groups")).toHaveValue(/"base": "\/stories\/all"/);
  await still(page, testInfo, "pagination-settings");

  await page.goto(`${siteBase}/plugins/tags`);
  await expect(page.getByLabel("GTM container ID")).toHaveValue("GTM-E2E1234");
  await still(page, testInfo, "tags-settings");

  const first = await page.request.get(`${live}/stories/all`);
  expect(first.status()).toBe(200);
  const firstHtml = await first.text();
  expect(firstHtml).toContain('<link rel="canonical" href="/stories/all">');
  expect(firstHtml).toContain('<link rel="next" href="/stories/all?offset=12">');
  expect(firstHtml).toContain('<a href="/stories/all?offset=24" aria-label="Page 3">3</a>');
  expect(firstHtml).not.toContain("gtm.start");
  const third = await page.request.get(`${live}/stories/all?offset=24`);
  expect(third.status()).toBe(200);
  const thirdHtml = await third.text();
  expect(thirdHtml).toContain('<link rel="canonical" href="/stories/all?offset=24">');
  expect(thirdHtml).toContain('<link rel="prev" href="/stories/all?offset=12">');
  expect(thirdHtml).toContain("Story 06");
  expect(thirdHtml).toContain("Story 01");
  expect(thirdHtml).not.toContain("Story 07");

  await page.goto(`${live}/stories/all?offset=12`);
  await expect(page.getByRole("link", { name: "Story 18" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Story 07" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Story 19" })).toHaveCount(0);
  await expect(page.locator('nav.pager [aria-current="page"]')).toHaveText("2");
  await still(page, testInfo, "pagination-live-page-2");
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await expect(page).toHaveURL(/\/stories\/all\/page\/3\/$|\/stories\/all\?offset=24$/);

  const requests: string[] = [];
  await page.route(/googletagmanager\.com|youtube/, async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/javascript", body: "" });
  });
  await page.goto(`${live}/`);
  await page.waitForLoadState("networkidle");
  expect(requests.filter((url) => url.includes("googletagmanager"))).toEqual([]);
  expect(await page.evaluate(() => window.localStorage.getItem("flagstage:consent"))).toBeNull();
  await page.evaluate(() =>
    (
      window as unknown as { flagstage: { consent: { grant(category: string): void } } }
    ).flagstage.consent.grant("marketing")
  );
  await expect.poll(() => requests.some((url) => url.includes("gtm.js?id=GTM-E2E1234"))).toBe(true);
  requests.length = 0;
  await page.reload();
  await expect.poll(() => requests.some((url) => url.includes("gtm.js?id=GTM-E2E1234"))).toBe(true);

  await page.goto(`${live}/watch`);
  await expect(page.getByRole("link", { name: "Watch: Course tour" })).toHaveAttribute(
    "href",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Play/ })).toHaveCount(0);
  await page.evaluate(() =>
    (
      window as unknown as { flagstage: { consent: { grant(category: string): void } } }
    ).flagstage.consent.grant("functional")
  );
  const play = page.getByRole("button", { name: "Play: Course tour" });
  await expect(play).toBeVisible();
  await expect(page.getByRole("link", { name: "Watch: Course tour" })).toBeHidden();
  await still(page, testInfo, "embed-play-button");
  await play.click();
  await expect(page.locator("iframe.fs-embed-frame")).toHaveAttribute(
    "src",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1"
  );
});
