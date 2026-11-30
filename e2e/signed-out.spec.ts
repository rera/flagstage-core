import { expect, test, type Page } from "@playwright/test";

async function expectNoShell(page: Page) {
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toHaveCount(0);
  await expect(page.locator("button[aria-haspopup='menu']")).toHaveCount(0);
  await expect(page.getByRole("complementary")).toHaveCount(0);
}

test("a signed-out visitor to the home page lands on the sign-in page", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expectNoShell(page);
});

for (const path of [
  "/no-access",
  "/sites",
  "/accounts",
  "/admin",
  "/admin/accounts",
  "/a/parks/sites"
]) {
  test(`a signed-out visitor to ${path} lands on the sign-in page`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
    await expectNoShell(page);
  });
}

test("public pages stay reachable without a session", async ({ page, request }) => {
  const health = await request.get("/api/health", { maxRedirects: 0 });
  expect(health.status()).toBe(200);

  await page.goto("/sign-in");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("button", { name: "Forgot password?" })).toBeVisible();
  await expectNoShell(page);

  await page.goto("/sign-in?reset=1");
  await expect(page).toHaveURL(/\/sign-in\?reset=1$/);

  await page.goto("/invitations/not-a-real-token");
  await expect(page).toHaveURL(/\/invitations\/not-a-real-token$/);
  await expect(page.getByRole("heading", { name: "This invitation is not valid" })).toBeVisible();
  await expectNoShell(page);
});

test("public endpoints answer without a session instead of redirecting", async ({ request }) => {
  const beacon = await request.get("/a.js", { maxRedirects: 0 });
  expect(beacon.status()).toBe(200);

  const collect = await request.post("/a/collect", { data: {}, maxRedirects: 0 });
  expect(collect.status()).toBe(204);

  const form = await request.post("/f/no-such-site/no-such-form", {
    form: { email: "visitor@example.com" },
    maxRedirects: 0
  });
  expect(form.status()).toBe(404);
});

test("a signed-in visitor to the home page still goes to their landing page", async ({ page }) => {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/admin\/accounts/);
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  const user = page.locator("aside").locator("button[aria-haspopup='menu']");
  await user.click();
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toHaveCount(0);
  await expect(user).toBeFocused();
});
