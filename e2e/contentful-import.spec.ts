import { expect, test, type Page } from "@playwright/test";

const published = `http://127.0.0.1:${process.env.E2E_CONTENTFUL_SITE_PORT ?? "4003"}/`;
const token = process.env.E2E_CONTENTFUL_TOKEN ?? "e2e-contentful-token";

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

async function startContentfulImport(page: Page, name: string) {
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(name);
  await page.getByLabel("Site address").fill(published);
  const importer = page.getByLabel("Importer");
  await expect(importer).toBeVisible();
  await importer.selectOption({ label: "Contentful" });
  await expect(page.getByRole("group", { name: "Contentful" })).toBeVisible();
}

test("a wrong token is explained and never shown back", async ({ page }) => {
  await signIn(page);
  await startContentfulImport(page, `Contentful wrong ${Date.now().toString(36)}`);
  await page.getByLabel("Space ID").fill("56u5qdsjym8c");
  const secret = "this-is-not-the-token-9876";
  await page.getByLabel("Access token").fill(secret);
  await page.getByRole("button", { name: "Check connection" }).click();
  const alert = page.getByRole("alert").filter({ hasText: "Contentful" });
  await expect(alert).toContainText("Contentful did not accept the access token");
  await expect(alert).not.toContainText(secret);
  await expect(page.getByLabel("Access token")).toHaveAttribute("type", "password");
});

test("a Contentful space is checked, previewed with a dry run, imported, and goes live", async ({
  page
}, testInfo) => {
  const stamp = Date.now().toString(36);
  await signIn(page);
  await startContentfulImport(page, `Contentful ${stamp}`);
  await page.getByLabel("Space ID").fill("56u5qdsjym8c");
  await page.getByLabel("Access token").fill(token);
  await page.getByLabel("Sample limit").fill("4");

  await page.getByRole("button", { name: "Check connection" }).click();
  const types = page.getByRole("table", { name: "Content types" });
  await expect(types).toBeVisible();
  const story = types.getByRole("row").filter({ hasText: "story" }).first();
  await expect(story.getByRole("checkbox", { name: "Import Story" })).toBeChecked();
  await expect(story.getByLabel("Story URL pattern")).toHaveValue("/story/{slug}");
  await expect(types.getByRole("checkbox", { name: "Import Person" })).not.toBeChecked();
  await expect(types.getByLabel("Person becomes")).toHaveValue("data");
  await types.getByRole("checkbox", { name: "Import Event" }).uncheck();
  await types.getByRole("checkbox", { name: "Import Tour" }).uncheck();
  await types.getByLabel("Page URL pattern", { exact: true }).fill("/pga-of-america/{slug}");
  await types.getByLabel("CustomPage URL pattern").fill("/{route}/{slug}");
  await types.getByLabel("StoriesPage URL pattern").fill("/stories");

  await page.getByRole("button", { name: "Dry run" }).click();
  const summary = page.getByRole("status").filter({ hasText: "Would import" });
  await expect(summary).toContainText("story: 4 of 12, up to 4");
  await expect(summary).toContainText(
    "/story/scheffler-holds-off-the-field-at-kapalua-1 answers 200"
  );
  await expect(summary).toContainText("Would import 10 pages");
  await page.getByLabel("Space ID").fill("anotherspace1");
  await expect(summary).toHaveCount(0);
  await expect(types).toHaveCount(0);
  await page.getByLabel("Space ID").fill("56u5qdsjym8c");
  await expect(summary).toContainText("Would import 10 pages");
  await expect(types.getByRole("checkbox", { name: "Import Event" })).not.toBeChecked();
  if (testInfo.project.name === "chromium") {
    await types.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("contentful-types.png") });
    await summary.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("contentful-dry-run.png") });
  }

  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  const siteId = page.url().match(/\/sites\/([^/]+)$/)?.[1] ?? "";
  await expect(page.getByText("Your pages are ready to review.")).toBeVisible({ timeout: 90_000 });

  const preview = await page.request.get(
    `/sites/${siteId}/live/story/scheffler-holds-off-the-field-at-kapalua-1/`
  );
  expect(preview.ok()).toBe(true);
  const body = await preview.text();
  expect(body).toContain("Scheffler holds off the field at Kapalua");
  expect(body).toContain("November 19, 2026");
  expect(body).toContain("/assets/contentful/asset002/hero-2.jpg");
  expect(body).not.toContain("{{");
  expect(body).not.toContain(token);
  const hub = await page.request.get(`/sites/${siteId}/live/stories/`);
  expect(hub.ok()).toBe(true);
  expect(await hub.text()).toContain("The latest from the PGA of America.");
  const image = await page.request.get(
    `/sites/${siteId}/live/assets/contentful/asset002/hero-2.jpg`
  );
  expect(image.ok()).toBe(true);

  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("button", { name: "Go live" })).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole("main").getByText("Live", { exact: true })).toBeVisible();
});
