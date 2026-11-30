import { expect, test, type Page } from "@playwright/test";

const password = "e2e-password-e2e-password";

async function signIn(page: Page, email: string, pathname: RegExp) {
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(pathname);
}

test("a brand-new invitee signs in from the invitation and accepts it with no prior access", async ({
  page,
  browser,
  baseURL
}, testInfo) => {
  await page.goto("/sign-in");
  await signIn(page, "jordan.lee@example.com", /\/a\/acme-events\/sites\/[^/]+/);
  const sitePath = new URL(page.url()).pathname.match(/^\/a\/acme-events\/sites\/[^/]+/)?.[0] ?? "";
  expect(sitePath).not.toBe("");

  const email = `mia.${testInfo.project.name}.${Date.now()}@example.com`;
  await page.goto(`${sitePath}/people`);
  await page.getByRole("link", { name: "Add person" }).click();
  await page.getByLabel("First name").fill("Mia");
  await page.getByLabel("Last name").fill("Park");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Add person" }).click();
  const link = (await page.locator("code", { hasText: "/invitations/" }).textContent()) ?? "";
  const invitation = new URL(link).pathname;
  expect(invitation).toMatch(/^\/invitations\/.+/);

  const context = await browser.newContext({ baseURL });
  const invitee = await context.newPage();
  const created = await invitee.request.post("/api/auth/sign-up/email", {
    data: { name: "Mia Park", email, password },
    headers: { origin: new URL(link).origin }
  });
  expect(created.ok()).toBe(true);
  await context.clearCookies();

  await invitee.goto(invitation);
  await expect(invitee.getByRole("heading", { name: "Invitation" })).toBeVisible();
  await invitee.getByRole("link", { name: "Sign in to accept this invitation." }).click();
  await expect(invitee).toHaveURL(/\/sign-in\?next=%2Finvitations%2F/);

  await signIn(invitee, email, new RegExp(`${invitation}$`));
  await expect(invitee).not.toHaveURL(/no-access/);
  await invitee.getByRole("button", { name: "Accept invitation" }).click();
  await expect(invitee).toHaveURL(new RegExp(`${sitePath}$`));
  await expect(invitee.getByText("This page is not available")).toHaveCount(0);
  await expect(invitee.locator("#content")).toBeVisible();

  await invitee.goto(invitation);
  await expect(
    invitee.getByRole("heading", { name: "This invitation is not valid" })
  ).toBeVisible();
  await context.close();
});

test("the sign-in return path never leaves the site", async ({ page }) => {
  await page.goto("/sign-in?next=%2F%2Fevil.example.org");
  await signIn(page, "jordan.lee@example.com", /\/a\/acme-events\/sites\/[^/]+/);
  expect(new URL(page.url()).hostname).not.toBe("evil.example.org");
});
