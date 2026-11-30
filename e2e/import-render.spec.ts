import { expect, test } from "@playwright/test";

import { siteSnapshots } from "./source";

const shell = `http://127.0.0.1:${process.env.E2E_RENDER_PORT ?? "4020"}/`;

test("an import reads content a script adds, because the browser renders the page", async ({
  page
}) => {
  const stamp = Date.now().toString(36);
  const siteName = `Harbor ${stamp}`;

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
  await page.getByLabel("Site address").fill(shell);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  await expect(page.getByRole("heading", { name: siteName })).toBeVisible();
  const siteId = page.url().match(/\/sites\/([^/]+)$/)?.[1];
  expect(siteId).toBeTruthy();

  await expect(async () => {
    const sources = siteSnapshots(siteId ?? "");
    expect(sources.length).toBeGreaterThan(0);
    const home = sources.find((source) => source.has("index.html"))?.read("index.html") ?? "";
    expect(home).toContain("<h1>Tide table</h1>");
    expect(home).toContain("High tide 06:14");
    expect(home).toContain("Low tide 12:40");
  }).toPass({ timeout: 90_000 });
});
