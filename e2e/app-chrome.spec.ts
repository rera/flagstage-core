import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./test";

const password = "e2e-password-e2e-password";

async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
}

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (item) => item.impact === "serious" || item.impact === "critical"
  );
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
}

const switcherButton = (page: Page) => page.getByRole("button", { name: /Switch account or site/ });
const switcherPanel = (page: Page) => page.getByRole("group", { name: "Accounts and sites" });
const userButton = (page: Page) => page.getByTestId("user-menu");
const accountGroups = (page: Page) => switcherPanel(page).locator("section");
const accountNames = (page: Page) => accountGroups(page).locator("> p");
const accountGroup = (page: Page, name: string) =>
  accountGroups(page).filter({ has: page.getByText(name, { exact: true }) });

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "desktop sidebar");
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("the switcher lists sites under each account and offers New site only where allowed", async ({
  page
}) => {
  await signIn(page, "sam@example.com");
  await switcherButton(page).click();
  const panel = switcherPanel(page);
  await expect(accountNames(page)).toHaveText(["Harbor Example Co", "North Studio"]);
  const harbor = accountGroup(page, "Harbor Example Co");
  await expect(harbor.getByRole("link", { name: /^All sites/ })).toBeVisible();
  await expect(harbor.getByRole("link", { name: /^Waterfront/ })).toBeVisible();
  await expect(harbor.getByRole("link", { name: /^Pier/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^New site/ })).toHaveCount(2);
  await expectAccessible(page);

  await accountGroup(page, "North Studio")
    .getByRole("button", { name: /^New site/ })
    .click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("heading", { name: "New site" })).toBeVisible();
  await expect(dialog.locator("input[name='accountId']")).not.toHaveValue("");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await switcherButton(page).click();
  await switcherPanel(page).getByRole("link", { name: /^Pier/ }).click();
  await expect(page).toHaveURL(/\/a\/harbor\/sites\/[^/]+$/);
  await expect(switcherButton(page)).toContainText("Pier");
});

test("a member who cannot create sites gets no New site row", async ({ page }) => {
  await signIn(page, "mia@example.com");
  await switcherButton(page).click();
  await expect(accountNames(page)).toHaveText(["Harbor Example Co"]);
  await expect(switcherPanel(page).getByRole("button", { name: /^New site/ })).toHaveCount(0);
});

test("a person with only site roles is offered their sites, not account pages", async ({
  page
}) => {
  await signIn(page, "quinn.reyes@example.com");
  await switcherButton(page).click();
  const panel = switcherPanel(page);
  await expect(accountNames(page)).toHaveText(["Harbor Example Co", "North Studio"]);
  await expect(panel.getByRole("link")).toHaveText([/^Pier/, /^Studio hall/]);
  await expect(panel.getByRole("button", { name: /^New site/ })).toHaveCount(0);
  await panel.getByRole("link", { name: /^Studio hall/ }).click();
  await expect(page.getByRole("heading", { name: "Studio hall", level: 1 })).toBeVisible();
});

test("a person with site roles on two sites of one account lands on a site", async ({ page }) => {
  await signIn(page, "dana.ortiz@example.com");
  await expect(page).toHaveURL(/\/a\/harbor\/sites\/[^/]+$/);
  await expect(page.getByRole("heading", { name: "Pier", level: 1 })).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/a\/harbor\/sites\/[^/]+$/);
  await expect(page.getByText("This page is not available")).toHaveCount(0);
  await page.goto("/a/harbor");
  await expect(page).toHaveURL(/\/a\/harbor\/sites\/[^/]+$/);
  await expect(page.getByText("This page is not available")).toHaveCount(0);

  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
  await expect(switcherButton(page)).toContainText("Harbor Example Co");
  await expect(switcherButton(page)).not.toContainText("All sites");
});

test("the open switcher adds no headings before the page title and closes on Tab out", async ({
  page
}) => {
  await signIn(page, "sam@example.com");
  await switcherButton(page).click();
  const panel = switcherPanel(page);
  await expect(panel).toBeVisible();
  await expect(page.locator("aside").getByRole("heading")).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector("h1, h2, h3, h4, h5, h6")?.tagName)).toBe(
    "H1"
  );

  await page.getByRole("searchbox", { name: "Find an account or site" }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(switcherButton(page)).toBeFocused();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(panel).toHaveCount(0);
  await expect(switcherButton(page)).not.toBeFocused();

  await switcherButton(page).click();
  await expect(panel).toBeVisible();
  const last = panel.getByRole("button", { name: /^New site/ }).last();
  await last.focus();
  await page.keyboard.press("Tab");
  await expect(panel).toHaveCount(0);
  await expect(page.locator("aside").locator(":focus")).toHaveCount(1);
});

test("closing New site from the switcher puts focus back on the switcher", async ({ page }) => {
  await signIn(page, "sam@example.com");
  await switcherButton(page).click();
  await accountGroup(page, "North Studio")
    .getByRole("button", { name: /^New site/ })
    .click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("heading", { name: "New site" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(switcherButton(page)).toBeFocused();
});

test("the user menu is a menu button with keyboard support", async ({ page }) => {
  await signIn(page, "ada@example.com");
  const user = userButton(page);
  await expect(user).toContainText("Ada Chen");
  await expect(user).toHaveAttribute("aria-expanded", "false");
  await user.focus();
  await page.keyboard.press("ArrowDown");
  await expect(user).toHaveAttribute("aria-expanded", "true");
  const signOut = page.getByRole("menuitem", { name: "Sign out" });
  await expect(page.getByRole("menuitem")).toHaveText(["Profile", "Security", "Sign out"]);
  await expect(page.getByRole("menuitem", { name: "Profile" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(signOut).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Profile" })).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(user).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Profile" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await user.click();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await user.click();
  await signOut.click();
  await expect(page).toHaveURL(/\/sign-in/);
});

test("every page shares one content width", async ({ page }) => {
  await signIn(page, "e2e@example.com");
  const widths = new Set<string>();
  for (const path of [
    "/admin",
    "/admin/accounts",
    "/admin/sites",
    "/admin/usage",
    "/admin/settings",
    "/a/harbor/sites",
    "/a/harbor/people",
    "/a/harbor/usage"
  ]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const box = await page.locator("main#content > div").first().boundingBox();
    expect(box?.width, path).toBeGreaterThan(900);
    widths.add(
      await page
        .locator("main#content > div")
        .first()
        .evaluate((element) => getComputedStyle(element).maxWidth)
    );
  }
  expect([...widths]).toEqual(["1280px"]);
  await page.context().clearCookies();
  await page.goto("/sign-in");
  expect(
    await page
      .locator("#content > div")
      .first()
      .evaluate((element) => getComputedStyle(element).maxWidth)
  ).toBe("1280px");
});

test("the sidebar never scrolls with the page and the user menu stays in view", async ({
  page
}) => {
  await signIn(page, "e2e@example.com");
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const main = page.locator("main#content");
  const user = userButton(page);
  const sidebar = page.locator("aside");

  async function expectPinned() {
    const height = page.viewportSize()?.height ?? 0;
    const box = await user.boundingBox();
    expect(box, "the user button is rendered").not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height);
    expect((await sidebar.boundingBox())!.y).toBe(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  }

  expect(await main.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expectPinned();
  await main.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  expect(await main.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expectPinned();
  await main.evaluate((el) => el.scrollTo(0, 0));
  await expectPinned();

  await page.setViewportSize({ width: 1440, height: 300 });
  const list = page.locator("aside > div.overflow-y-auto");
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expectPinned();
  await expect(page.locator("aside a[aria-label]").first()).toBeInViewport();
  await user.click();
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeInViewport();
});
