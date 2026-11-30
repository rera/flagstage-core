import { deflateSync } from "node:zlib";

import { expect, test, type Page } from "@playwright/test";

const password = "e2e-password-e2e-password";
const baseURL = `http://127.0.0.1:${process.env.E2E_PORT ?? "3100"}`;

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
);
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function solidPng(width: number, height: number) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x7a)]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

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

async function saveBrand(
  page: Page,
  fields: { name?: string; logo?: Buffer; primary?: string; accent?: string }
) {
  await page.goto("/admin/settings/brand");
  await page.getByLabel("Product name").fill(fields.name ?? "");
  if (fields.logo) {
    await page.getByLabel("Logo", { exact: true }).setInputFiles({
      name: "logo.png",
      mimeType: "image/png",
      buffer: fields.logo
    });
  }
  await page.getByLabel("Primary color (optional)").fill(fields.primary ?? "");
  await page.getByLabel("Accent color (optional)").fill(fields.accent ?? "");
  // The browser's own pattern check would stop a bad color before it reaches the server.
  await page
    .locator("form:has(#productName)")
    .evaluate((form: HTMLFormElement) => (form.noValidate = true));
  await Promise.all([
    page.waitForURL(/[?&](error|saved)=/),
    page.getByRole("button", { name: "Save" }).click()
  ]);
}

test("a wide wordmark and a square mark both stay inside the logo slot", async ({
  page,
  browser
}) => {
  await signIn(page, "e2e@example.com");
  try {
    for (const [width, height] of [
      [400, 80],
      [90, 90],
      [60, 300]
    ] as const) {
      await saveBrand(page, { name: "Acme Sites", logo: solidPng(width, height) });
      await expect(page.locator("p[role='status']")).toHaveText("Branding saved.");

      const anon = await browser.newContext({ baseURL });
      try {
        const signedOut = await anon.newPage();
        await signedOut.goto("/sign-in");
        const logo = signedOut.getByRole("link", { name: "Acme Sites" }).locator("img");
        await expect(logo).toBeVisible();
        await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete)).toBe(true);
        const box = (await logo.boundingBox())!;
        expect(box.height).toBeLessThanOrEqual(40.5);
        expect(box.width).toBeLessThanOrEqual(224.5);
        expect(box.width / box.height).toBeCloseTo(width / height, 1);
      } finally {
        await anon.close();
      }

      await page.goto("/a/harbor/sites");
      const shell = page.getByRole("link", { name: "Acme Sites" }).first().locator("img");
      await expect(shell).toBeVisible();
      await expect.poll(() => shell.evaluate((img: HTMLImageElement) => img.complete)).toBe(true);
      const box = (await shell.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(40.5);
      expect(box.width).toBeLessThanOrEqual(216.5);
      expect(box.width / box.height).toBeCloseTo(width / height, 1);
    }
  } finally {
    await resetBrand(page);
  }
});

test("brand colors reach the design tokens, and a bad color changes nothing", async ({
  page,
  browser
}) => {
  const primary = async (target: Page) => {
    await target.waitForLoadState("networkidle");
    return target
      .getByRole("button", { name: "Sign in" })
      .evaluate((button) => getComputedStyle(button).backgroundColor);
  };
  const anon = await browser.newContext({ baseURL });
  const signedOut = await anon.newPage();
  await signedOut.goto("/sign-in");
  const neutral = await primary(signedOut);
  expect(neutral).not.toBe("rgb(122, 31, 162)");
  await signIn(page, "e2e@example.com");
  try {
    await saveBrand(page, { primary: "#7A1FA2", accent: "#ffd400" });
    await expect(page.locator("p[role='status']")).toHaveText("Branding saved.");
    await signedOut.goto("/sign-in");
    expect(await primary(signedOut)).toBe("rgb(122, 31, 162)");
    expect(
      await signedOut.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--brand-signal").trim()
      )
    ).toBe("#ffd400");

    for (const [fields, message] of [
      [{ primary: "red" }, "primary color was not saved"],
      [{ primary: "#ffd400" }, "primary color was not saved"],
      [{ accent: "#12" }, "accent color was not saved"]
    ] as const) {
      await saveBrand(page, fields);
      await expect(page.locator("p[role='alert']")).toContainText(message);
    }
    await signedOut.goto("/sign-in");
    expect(await primary(signedOut)).toBe("rgb(122, 31, 162)");

    await resetBrand(page);
    await signedOut.goto("/sign-in");
    expect(await primary(signedOut)).toBe(neutral);
  } finally {
    await resetBrand(page);
    await anon.close();
  }
});

test("the document head, share card, and manifest use the saved name", async ({
  page,
  browser
}) => {
  const anon = await browser.newContext({ baseURL });
  const visitor = await anon.newPage();
  const meta = (name: string) =>
    visitor.locator(`meta[property='${name}'], meta[name='${name}']`).first();
  await visitor.goto("/sign-in");
  await expect(visitor).toHaveTitle("Flagstage Core");
  await expect(meta("og:site_name")).toHaveAttribute("content", "Flagstage");
  expect((await (await visitor.request.get("/manifest.webmanifest")).json()).name).toBe(
    "Flagstage Core"
  );

  await signIn(page, "e2e@example.com");
  try {
    await saveBrand(page, { name: "Acme Sites", logo: solidPng(120, 40) });
    await expect(page.locator("p[role='status']")).toHaveText("Branding saved.");

    for (const path of [
      "/sign-in",
      "/sign-in?reset=1",
      "/sign-in?error=1",
      "/bootstrap",
      "/bootstrap?token=nope",
      "/no-such-page",
      "/a/no-such-account/sites"
    ]) {
      await visitor.goto(path);
      await expect(visitor, path).toHaveTitle("Acme Sites");
    }

    await visitor.goto("/sign-in");
    await expect(meta("og:site_name")).toHaveAttribute("content", "Acme Sites");
    await expect(meta("og:title")).toHaveAttribute("content", "Acme Sites");
    await expect(meta("twitter:title")).toHaveAttribute("content", "Acme Sites");
    await expect(meta("application-name")).toHaveAttribute("content", "Acme Sites");
    await expect(visitor.locator("link[rel='apple-touch-icon']")).toHaveAttribute(
      "href",
      /^\/brand\/logo\?v=[0-9a-f]{12}$/
    );
    await expect(visitor.locator("link[rel='icon']")).toHaveAttribute(
      "href",
      /^\/brand\/logo\?v=[0-9a-f]{12}$/
    );
    const manifest = await (await visitor.request.get("/manifest.webmanifest")).json();
    expect(manifest).toMatchObject({ name: "Acme Sites", short_name: "Acme Sites" });
    expect(manifest.icons[0].src).toMatch(/^\/brand\/logo\?v=[0-9a-f]{12}$/);
    expect(JSON.stringify(manifest)).not.toContain("Flagstage");

    await page.goto("/a/harbor/sites");
    await expect(page).toHaveTitle("Acme Sites");
  } finally {
    await resetBrand(page);
    await anon.close();
  }
});
