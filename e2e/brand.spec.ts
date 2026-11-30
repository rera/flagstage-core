import { expect, test, type Page } from "@playwright/test";

const password = "e2e-password-e2e-password";
const baseURL = `http://127.0.0.1:${process.env.E2E_PORT ?? "3100"}`;

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
);
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
}

async function resetBrand(page: Page) {
  await page.goto("/admin/settings/brand");
  await page.getByRole("button", { name: "Reset to the deployment defaults" }).click();
  await expect(page.locator("p[role='status']")).toHaveText("Branding saved.");
}

for (const [role, email] of [
  ["an account member", "mia@example.com"],
  ["an account admin", "ada@example.com"],
  ["a site owner", "jordan.lee@example.com"]
] as const) {
  test(`${role} cannot open branding settings`, async ({ page }) => {
    await signIn(page, email);
    await page.goto("/admin/settings/brand");
    await expect(page).not.toHaveURL(/\/admin\//);
    await expect(page.getByRole("heading", { name: "Settings" })).toHaveCount(0);
    await expect(page.getByLabel("Product name")).toHaveCount(0);
  });
}

test("the sign-in page shows the deployment brand until an admin saves one", async ({
  browser
}) => {
  const anon = await browser.newContext({ baseURL });
  try {
    const page = await anon.newPage();
    await page.goto("/sign-in");
    await expect(page).toHaveTitle("Flagstage Core");
    await expect(page.getByRole("link", { name: "Flagstage" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Flagstage" }).locator("img")).toHaveAttribute(
      "src",
      "/brand/logo"
    );
    await expect(page.locator('link[rel="icon"]')).toHaveCount(0);
  } finally {
    await anon.close();
  }
});

test("a platform admin rebrands sign-in, the shell, and the title", async ({ page, browser }) => {
  await signIn(page, "e2e@example.com");
  try {
    await page.goto("/admin/settings/brand");
    await expect(page.getByRole("navigation", { name: "Settings" })).toContainText("Branding");

    await page.getByLabel("Product name").fill("Acme Sites");
    await page.getByLabel("Logo", { exact: true }).setInputFiles({
      name: "logo.png",
      mimeType: "image/png",
      buffer: png
    });
    await page.getByLabel("Favicon (optional)").setInputFiles({
      name: "favicon.png",
      mimeType: "image/png",
      buffer: png
    });
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("p[role='status']")).toHaveText("Branding saved.");
    await expect(page).toHaveTitle("Acme Sites");
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
      "href",
      /^\/brand\/favicon\?v=[0-9a-f]{12}$/
    );

    // The shell around the settings page updates without a reload.
    await expect(
      page.locator("a[aria-label='Acme Sites']:not([href='/admin/settings/brand']) img").first()
    ).toHaveAttribute("src", /^\/brand\/logo\?v=[0-9a-f]{12}$/);
    await page.goto("/a/harbor/sites");
    await expect(page).toHaveTitle("Acme Sites");
    await expect(
      page.getByRole("link", { name: "Acme Sites" }).first().locator("img")
    ).toHaveAttribute("src", /^\/brand\/logo\?v=[0-9a-f]{12}$/);

    const served = await page.request.get(
      (await page.locator('link[rel="icon"]').getAttribute("href")) ?? "/brand/favicon"
    );
    expect(served.headers()["content-type"]).toBe("image/png");
    expect(Buffer.compare(await served.body(), png)).toBe(0);

    const anon = await browser.newContext({ baseURL });
    try {
      const signedOut = await anon.newPage();
      await signedOut.goto("/sign-in");
      await expect(signedOut).toHaveTitle("Acme Sites");
      await expect(signedOut.getByText("Acme Sites", { exact: true })).toBeVisible();
      await expect(
        signedOut.getByRole("link", { name: "Acme Sites" }).locator("img")
      ).toHaveAttribute("src", /^\/brand\/logo\?v=[0-9a-f]{12}$/);
      await expect(signedOut.getByText("Flagstage")).toHaveCount(0);
    } finally {
      await anon.close();
    }

    await page.goto("/admin/settings/brand");
    await page.getByLabel("Show only the logo, without the name beside it").check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("p[role='status']")).toHaveText("Branding saved.");
    const logoOnly = await browser.newContext({ baseURL });
    try {
      const signedOut = await logoOnly.newPage();
      await signedOut.goto("/sign-in");
      await expect(signedOut.getByRole("link", { name: "Acme Sites" })).toBeVisible();
      await expect(signedOut.getByText("Acme Sites", { exact: true })).toHaveCount(0);
    } finally {
      await logoOnly.close();
    }
  } finally {
    await resetBrand(page);
  }
  const anon = await browser.newContext({ baseURL });
  try {
    const signedOut = await anon.newPage();
    await signedOut.goto("/sign-in");
    await expect(signedOut).toHaveTitle("Flagstage Core");
    await expect(signedOut.getByRole("link", { name: "Flagstage" })).toBeVisible();
  } finally {
    await anon.close();
  }
});

test("an SVG or oversize upload is refused and nothing changes", async ({ page }) => {
  await signIn(page, "e2e@example.com");
  try {
    await page.goto("/admin/settings/brand");
    await page.getByLabel("Product name").fill("Acme Sites");
    await page.getByLabel("Logo", { exact: true }).setInputFiles({
      name: "logo.svg",
      mimeType: "image/svg+xml",
      buffer: svg
    });
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("p[role='alert']")).toContainText("SVG is not accepted");
    await expect(page).toHaveTitle("Flagstage Core");

    await page.getByLabel("Logo", { exact: true }).setInputFiles({
      name: "logo.png",
      mimeType: "image/png",
      buffer: Buffer.concat([png, Buffer.alloc(600 * 1024)])
    });
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("p[role='alert']")).toContainText("512 KB or less");
    await expect(page).toHaveTitle("Flagstage Core");
  } finally {
    await resetBrand(page);
  }
});
