import { request as httpRequest } from "node:http";

import { expect, test, type Page } from "@playwright/test";

const fixture = `http://127.0.0.1:${process.env.E2E_FIXTURE_PORT ?? "3999"}/`;
const devSitesPort = Number(process.env.DEV_SITES_PORT ?? 8088);
const password = "e2e-password-e2e-password";

function fetchLive(host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: devSitesPort, path, headers: { host } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8")
          })
        );
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function signIn(page: Page, email: string, secret = password) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(secret);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
}

async function signOut(page: Page) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  const user = page.getByTestId("user-menu");
  if (!(await user.isVisible()) && (await menu.isVisible())) await menu.click();
  const leaving = page.getByRole("menuitem", { name: "Sign out" });
  // A click before the page hydrates does nothing, so open the menu again until it shows.
  await expect(async () => {
    if (!(await leaving.isVisible())) await user.click({ timeout: 3000 });
    await expect(leaving).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  await leaving.click();
  await expect(page).toHaveURL(/\/sign-in/);
}

async function open(page: Page, path: string) {
  // A page the editor is still leaving can abort the first navigation.
  await expect(async () => {
    await page.goto(path);
  }).toPass({ timeout: 30_000 });
}

async function addAlert(
  page: Page,
  alert: { message: string; level?: string; link?: string; start?: string; end?: string }
) {
  const dialog = page.getByRole("dialog");
  await expect(async () => {
    // A click that lands before the page hydrates does nothing, so click again until the form is open.
    if (!(await dialog.isVisible())) {
      await page.getByRole("button", { name: "Add alert", exact: true }).click();
    }
    await expect(dialog.getByLabel("Message")).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 45_000 });
  await dialog.getByLabel("Message").fill(alert.message);
  if (alert.level) await dialog.getByLabel("Level").selectOption(alert.level);
  if (alert.link) await dialog.getByLabel("Link (optional)").fill(alert.link);
  if (alert.start) await dialog.getByLabel("Start").fill(alert.start);
  if (alert.end) await dialog.getByLabel("End").fill(alert.end);
  await dialog.getByRole("button", { name: "Add alert" }).click();
  await expect(dialog).toHaveCount(0);
}

test("alerts are added on the Schedule page, show on the live site, and end with no publish", async ({
  page,
  browser
}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "one browser is enough");
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const host = `alerts-${stamp}.localhost`;

  await signIn(page, "e2e@example.com");
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(`Alerts ${stamp}`);
  await page.getByLabel("Site address").fill(fixture);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  const siteId = page.url().match(/\/sites\/([^/?#]+)/)?.[1] ?? "";
  const siteBase = `/a/parks/sites/${siteId}`;

  await page.goto(`${siteBase}/edit`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Go live" })).toBeVisible();
  }).toPass({ timeout: 60_000 });
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });
  await expect(async () => {
    expect((await fetchLive(host, "/")).status).toBe(200);
  }).toPass({ timeout: 30_000 });

  const home = await fetchLive(host, "/");
  expect(home.body).toContain('<script src="/_flagstage/alerts.js" defer></script>');
  expect((await fetchLive(host, "/_flagstage/alerts.js")).status).toBe(200);
  expect(JSON.parse((await fetchLive(host, "/_content/alerts.json")).body)).toEqual({
    version: 1,
    kind: "alerts",
    alerts: []
  });

  await open(page, `${siteBase}/schedule`);
  await expect(
    page.getByRole("heading", { name: "Schedule", level: 2, exact: true })
  ).toBeVisible();
  await expect(page.getByText("Nothing scheduled")).toBeVisible();

  const start = await page.evaluate(() => {
    const date = new Date(Date.now() + 75_000);
    date.setSeconds(0, 0);
    if (date.getTime() < Date.now() + 30_000) date.setMinutes(date.getMinutes() + 1);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  });
  await addAlert(page, { message: "Starts soon", start });
  await expect(page.getByRole("heading", { name: "Upcoming", level: 3 })).toBeVisible();

  const watcher = await (await browser.newContext({ timezoneId: "America/New_York" })).newPage();
  await watcher.goto(`http://${host}:${devSitesPort}/`);
  await watcher.waitForLoadState("networkidle");
  await expect(watcher.locator("[data-flagstage-alert]")).toHaveCount(0);

  await addAlert(page, {
    message: "Garden closed today",
    level: "warning",
    link: "/visit"
  });
  await expect(page).toHaveURL(new RegExp(`${siteBase}/schedule$`));
  const active = page
    .getByRole("region", { name: "Active" })
    .or(page.locator("section[aria-labelledby='schedule-active']"));
  await expect(active.getByText("Garden closed today")).toBeVisible();
  await expect(active.getByText("Alert · warning")).toBeVisible();
  await expect(active.getByText("Showing now, until someone ends it")).toBeVisible();
  await expect(
    page.locator("section[aria-labelledby='schedule-upcoming']").getByText("Starts soon")
  ).toBeVisible();

  await expect(async () => {
    const file = JSON.parse((await fetchLive(host, "/_content/alerts.json")).body) as {
      alerts: Array<{ id: string; message: string }>;
    };
    expect(file.alerts.map((alert) => alert.message).sort()).toEqual([
      "Garden closed today",
      "Starts soon"
    ]);
  }).toPass({ timeout: 15_000 });
  expect((await fetchLive(host, "/_content/schema/alerts.schema.json")).status).toBe(200);

  const reader = await (await browser.newContext({ timezoneId: "America/New_York" })).newPage();
  await reader.goto(`http://${host}:${devSitesPort}/`);
  const banner = reader.locator("[data-flagstage-alert]");
  await expect(banner).toHaveCount(1);
  await expect(banner).toContainText("Garden closed today");
  await expect(banner.getByRole("link", { name: "Learn more" })).toHaveAttribute("href", "/visit");
  await expect(reader.getByText("Parks", { exact: false }).first()).toBeVisible();

  await open(page, siteBase);
  await expect(page.getByText("Alert showing on every page:")).toBeVisible();
  await expect(page.getByText("Garden closed today")).toBeVisible();
  await expect(page.getByText("Starts soon")).toHaveCount(0);

  await open(page, `${siteBase}/schedule`);
  await page.getByRole("button", { name: "Edit alert: Garden closed today" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Message").fill("Garden reopens at noon");
  await dialog.getByLabel("Level").selectOption("info");
  await dialog.getByRole("button", { name: "Save alert" }).click();
  await expect(page.locator("li").getByText("Garden reopens at noon")).toBeVisible();

  await page.getByRole("button", { name: "Add alert", exact: true }).click();
  await dialog.getByLabel("Message").fill("x");
  await dialog.getByLabel("Start").fill("2099-01-02T09:00");
  await dialog.getByLabel("End").fill("2099-01-01T09:00");
  await dialog.getByRole("button", { name: "Add alert" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "An alert must start before it ends" })
  ).toBeVisible();

  await expect(page.locator("li").getByText("Starts soon")).toBeVisible();
  await expect(
    watcher.locator("[data-flagstage-alert]").filter({ hasText: "Starts soon" })
  ).toBeVisible({ timeout: 150_000 });
  await expect(watcher.locator("[data-flagstage-alert]")).toHaveCount(1);

  await page.reload();
  await expect(
    page.locator("section[aria-labelledby='schedule-active']").getByText("Starts soon")
  ).toBeVisible();
  await page.getByRole("button", { name: "End alert: Starts soon" }).click();
  await expect(
    page.locator("section[aria-labelledby='schedule-past']").getByText("Starts soon")
  ).toBeVisible();
  await page.getByRole("button", { name: "End alert: Garden reopens at noon" }).click();
  await expect(
    page.locator("section[aria-labelledby='schedule-past']").getByText("Garden reopens at noon")
  ).toBeVisible();
  await expect(page.locator("section[aria-labelledby='schedule-active']")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^End alert/ })).toHaveCount(0);

  await expect(async () => {
    const file = JSON.parse((await fetchLive(host, "/_content/alerts.json")).body) as {
      alerts: unknown[];
    };
    expect(file.alerts).toEqual([]);
  }).toPass({ timeout: 15_000 });
  await reader.reload();
  await expect(reader.locator("[data-flagstage-alert]")).toHaveCount(0);

  const old = await page.request.get(`${siteBase}/scheduled?alertError=gone`, { maxRedirects: 0 });
  expect(old.status()).toBeGreaterThanOrEqual(300);
  expect(old.status()).toBeLessThan(400);
  expect(old.headers().location ?? "").toContain(`${siteBase}/schedule?alertError=gone`);
  await open(page, `${siteBase}/scheduled`);
  await expect(page).toHaveURL(new RegExp(`${siteBase}/schedule$`));
});

test("a viewer sees the schedule but cannot add, change, or end an alert", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "one browser is enough");
  await signIn(page, "jordan.lee@example.com");
  await expect(page).toHaveURL(/\/a\/acme-events\/sites\/([^/]+)/);
  const siteId = page.url().match(/\/sites\/([^/?]+)/)?.[1] ?? "";
  const schedule = `/a/acme-events/sites/${siteId}/schedule`;
  const message = `Parking lot B is closed ${Date.now().toString(36)}`;

  await open(page, schedule);
  await addAlert(page, { message, level: "critical" });
  await expect(page.locator("li").getByText(message)).toBeVisible();
  await expect(page.getByRole("button", { name: `Edit alert: ${message}` })).toBeVisible();
  await expect(page.getByRole("button", { name: `End alert: ${message}` })).toBeVisible();
  await signOut(page);

  await signIn(page, "riley.chen@example.com");
  await open(page, schedule);
  await expect(
    page.getByRole("heading", { name: "Schedule", level: 2, exact: true })
  ).toBeVisible();
  await expect(page.locator("li").getByText(message)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add alert" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Edit|End) alert/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Cancel|Reschedule/ })).toHaveCount(0);
  await signOut(page);

  await signIn(page, "jordan.lee@example.com");
  await open(page, schedule);
  await page.getByRole("button", { name: `End alert: ${message}` }).click();
  await expect(
    page.locator("section[aria-labelledby='schedule-past']").getByText(message)
  ).toBeVisible();
});
