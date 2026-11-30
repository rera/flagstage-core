import { expect, test, type Page } from "@playwright/test";

const unreachable = "http://127.0.0.1:9/";

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

test("a failed import can be retried, and a site is deleted only after its name is typed", async ({
  page
}) => {
  const name = `Quarry ${Date.now().toString(36)}`;
  await signIn(page);
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(name);
  await page.getByLabel("Site address").fill(unreachable);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  const siteUrl = page.url();

  const retry = page.getByRole("button", { name: "Retry import" });
  await expect(retry).toBeVisible({ timeout: 60_000 });
  await retry.click();
  await expect(page).toHaveURL(siteUrl);
  await expect(retry).toBeVisible({ timeout: 60_000 });

  await page.goto(`${siteUrl}/settings`);
  const remove = page.getByRole("button", { name: "Delete site" });
  await expect(remove).toBeDisabled();
  await page.getByLabel(/to confirm/).fill(`${name} extra`);
  await expect(remove).toBeDisabled();
  await page.getByLabel(/to confirm/).fill(name);
  await expect(remove).toBeEnabled();
  await remove.click();

  await expect(page).toHaveURL(/\/a\/parks\/sites$/);
  await expect(page.getByText(name)).toHaveCount(0);
  const gone = await page.goto(siteUrl);
  expect(gone?.status()).toBe(404);
});
