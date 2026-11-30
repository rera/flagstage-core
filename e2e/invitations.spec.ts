import { expect, test, type Page } from "@playwright/test";

const password = "e2e-password-e2e-password";

async function signIn(page: Page, email: string, pathname: RegExp) {
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(pathname);
}

test("a brand-new invitee sets a password on the invitation page and joins with no prior access", async ({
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
  await invitee.goto(invitation);
  await expect(invitee.getByRole("heading", { name: "Set your password" })).toBeVisible();
  await expect(invitee.getByLabel("Email")).toHaveValue(email);
  await expect(invitee.getByLabel("Name")).toHaveValue("Mia Park");
  await invitee.getByLabel("Password", { exact: true }).fill(password);
  await invitee.getByLabel("Confirm password").fill(`${password}-different`);
  await expect(invitee.getByText("The two passwords do not match.")).toBeVisible();
  await expect(invitee.getByRole("button", { name: "Set password and accept" })).toBeDisabled();

  await invitee.getByLabel("Password", { exact: true }).fill(password);
  await invitee.getByLabel("Confirm password").fill(password);
  await expect(invitee.getByRole("button", { name: "Set password and accept" })).toBeEnabled();
  await invitee.getByRole("button", { name: "Set password and accept" }).click();
  await expect(invitee).toHaveURL(new RegExp(`${sitePath}$`));
  await expect(invitee.getByText("This page is not available")).toHaveCount(0);
  await expect(invitee.locator("#content")).toBeVisible();

  await context.clearCookies();
  await invitee.goto("/sign-in");
  await signIn(invitee, email, /\/a\/acme-events\/sites\/[^/]+/);

  await invitee.goto(invitation);
  await expect(
    invitee.getByRole("heading", { name: "This invitation is not valid" })
  ).toBeVisible();
  await context.close();
});

test("the public sign-up endpoint is closed, so an address cannot be claimed ahead of its owner", async ({
  request,
  baseURL
}, testInfo) => {
  const email = `claim.${testInfo.project.name}.${Date.now()}@example.com`;
  const refused = await request.post("/api/auth/sign-up/email", {
    data: { name: "Claimed", email, password },
    headers: { origin: new URL(baseURL ?? "http://127.0.0.1").origin }
  });
  expect(refused.status()).toBe(400);
  expect(await refused.json()).toMatchObject({ code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" });

  const signedIn = await request.post("/api/auth/sign-in/email", {
    data: { email, password },
    headers: { origin: new URL(baseURL ?? "http://127.0.0.1").origin }
  });
  expect(signedIn.ok()).toBe(false);
});

test("the sign-in return path never leaves the site", async ({ page }) => {
  await page.goto("/sign-in?next=%2F%2Fevil.example.org");
  await signIn(page, "jordan.lee@example.com", /\/a\/acme-events\/sites\/[^/]+/);
  expect(new URL(page.url()).hostname).not.toBe("evil.example.org");
});
