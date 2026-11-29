import { statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

const corpus = `http://127.0.0.1:${process.env.E2E_CORPUS_PORT ?? "4000"}/`;
const storageDir = process.env.FS_STORAGE_DIR ?? "/tmp/flagstage-e2e-storage";

function fetchLive(
  host: string,
  path: string
): Promise<{ status: number; body: string; type: string }> {
  const port = Number(process.env.DEV_SITES_PORT ?? 8088);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
          type: String(response.headers["content-type"] ?? "")
        });
      });
    });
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

async function publish(page: Page, siteId: string, first: boolean) {
  await page.goto(`/a/parks/sites/${siteId}/edit`);
  if (first) {
    await page.getByRole("button", { name: "Go live" }).click();
    await expect(page.getByRole("status")).toHaveText("This snapshot is live.", {
      timeout: 60_000
    });
    return;
  }
  const now = page.getByRole("button", { name: "Publish now", exact: true });
  await now.click();
  await expect(now).toHaveCount(0, { timeout: 60_000 });
}

function liveFile(siteId: string, path: string): number {
  return statSync(join(storageDir, "live", siteId, path)).mtimeMs;
}

test("an outside front end can read the chrome and content feeds from the live host", async ({
  page
}) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const siteName = `Feeds ${stamp}`;
  const live = `feeds-${stamp}.localhost`;

  await signIn(page);
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(siteName);
  await page.getByLabel("Site address").fill(corpus);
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
  await publish(page, siteId, true);

  await expect(async () => {
    const home = await fetchLive(live, "/");
    expect(home.status).toBe(200);
  }).toPass({ timeout: 30_000 });
  expect((await fetchLive(live, "/_content/chrome.json")).status).toBe(404);

  await page.waitForLoadState("networkidle");
  await expect(async () => {
    await page.goto(`${siteBase}/plugins`);
    await expect(page.getByRole("heading", { name: "Plugins", level: 2 })).toBeVisible({
      timeout: 5000
    });
  }).toPass({ timeout: 30_000 });
  const card = page.getByRole("listitem").filter({ hasText: "Feeds" });
  await expect(card.getByText("Off", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await page.getByRole("link", { name: /Feeds/ }).click();
  await expect(page).toHaveURL(new RegExp(`${siteBase}/plugins/feeds$`));
  await page.getByLabel("Page size").fill("10");
  await page
    .getByLabel("Alerts")
    .fill(
      JSON.stringify([
        { id: "weather", message: "Course closed today", level: "warning", href: "/visit" }
      ])
    );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();

  const draft = await page.request.get(`/sites/${siteId}/live/_content/chrome.json`);
  expect(draft.status()).toBe(200);
  expect(await draft.text()).toContain("Course closed today");
  expect((await fetchLive(live, "/_content/chrome.json")).status).toBe(404);
  expect((await fetchLive(live, "/_content/stories/01.json")).status).toBe(404);

  await publish(page, siteId, false);
  let chromeBody = "";
  await expect(async () => {
    const chrome = await fetchLive(live, "/_content/chrome.json");
    expect(chrome.status).toBe(200);
    chromeBody = chrome.body;
  }).toPass({ timeout: 30_000 });

  const chromeFeed = JSON.parse(chromeBody) as {
    version: number;
    kind: string;
    navigation: Array<{ label: string; href?: string }>;
    footer: { text: string[] };
    alerts: Array<{ id: string; message: string; level: string }>;
  };
  expect(chromeFeed).toMatchObject({ version: 1, kind: "chrome" });
  expect(chromeFeed.navigation.map((item) => item.label)).toEqual(
    expect.arrayContaining(["Home", "News", "Visit", "About"])
  );
  expect(chromeFeed.navigation.find((item) => item.label === "News")?.href).toBe("/news");
  expect(chromeFeed.footer.text).toEqual(["Grove footer for every page."]);
  expect(chromeFeed.alerts).toEqual([
    { id: "weather", message: "Course closed today", level: "warning", href: "/visit" }
  ]);

  const chromeResponse = await fetchLive(live, "/_content/chrome.json");
  expect(chromeResponse.type).toContain("application/json");

  const entry = await fetchLive(live, "/_content/stories/01.json");
  expect(entry.status).toBe(200);
  expect(entry.type).toContain("application/json");
  expect(JSON.parse(entry.body)).toMatchObject({
    version: 1,
    kind: "entry",
    type: "stories",
    id: "01",
    url: "/stories/01/",
    title: "Story 01",
    description: "Story 01 tells one visit to the grove.",
    date: "2020-01-01",
    section: "Stories",
    tags: ["grove"]
  });

  const list = JSON.parse((await fetchLive(live, "/_content/stories.json")).body) as {
    page: number;
    pages: number;
    total: number;
    next: string | null;
    items: Array<{ id: string; feed: string }>;
  };
  expect(list).toMatchObject({
    page: 1,
    pages: 3,
    total: 30,
    next: "/_content/stories.page-2.json"
  });
  expect(list.items.map((item) => item.id)).toEqual([
    "30",
    "29",
    "28",
    "27",
    "26",
    "25",
    "24",
    "23",
    "22",
    "21"
  ]);
  const last = JSON.parse((await fetchLive(live, "/_content/stories.page-3.json")).body) as {
    items: Array<{ id: string }>;
    next: string | null;
  };
  expect(last.items.map((item) => item.id)).toEqual([
    "10",
    "09",
    "08",
    "07",
    "06",
    "05",
    "04",
    "03",
    "02",
    "01"
  ]);
  expect(last.next).toBeNull();
  const types = JSON.parse((await fetchLive(live, "/_content/index.json")).body) as {
    types: Array<{ type: string; count: number }>;
  };
  expect(types.types.find((item) => item.type === "stories")).toMatchObject({ count: 30 });
  const schema = await fetchLive(live, "/_content/schema/list.schema.json");
  expect(schema.status).toBe(200);
  expect(JSON.parse(schema.body)).toMatchObject({ type: "object" });

  const entryBefore = liveFile(siteId, "_content/stories/01.json");
  const chromeBefore = liveFile(siteId, "_content/chrome.json");
  await new Promise((resolve) => setTimeout(resolve, 50));

  await page.goto(`${siteBase}/plugins/feeds`);
  await page
    .getByLabel("Alerts")
    .fill(JSON.stringify([{ id: "weather", message: "Course reopens at noon", level: "info" }]));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  expect(JSON.parse((await fetchLive(live, "/_content/chrome.json")).body).alerts[0].message).toBe(
    "Course closed today"
  );
  await publish(page, siteId, false);
  await expect(async () => {
    const chrome = JSON.parse((await fetchLive(live, "/_content/chrome.json")).body) as {
      alerts: Array<{ message: string }>;
    };
    expect(chrome.alerts[0]?.message).toBe("Course reopens at noon");
  }).toPass({ timeout: 30_000 });

  expect(liveFile(siteId, "_content/chrome.json")).toBeGreaterThan(chromeBefore);
  expect(liveFile(siteId, "_content/stories/01.json")).toBe(entryBefore);
});
