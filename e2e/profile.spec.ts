import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const require = createRequire(
  join(dirname(fileURLToPath(import.meta.url)), "../apps/web/package.json")
);
const { Client } = require("pg") as {
  Client: new (config: { connectionString: string }) => {
    connect(): Promise<void>;
    end(): Promise<void>;
    query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  };
};

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://flagstage:flagstage@127.0.0.1:54329/flagstage";
const password = "e2e-password-e2e-password";
const newPassword = "a-different-password-1";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
}

/** A new person in the Parks account. They share the seeded password, so a test can change theirs freely. */
async function createPerson(first: string, last: string) {
  const id = randomUUID();
  const email = `${first}.${id.slice(0, 8)}@example.com`.toLowerCase();
  await sql(`insert into "user" (id, name, email, "emailVerified") values ($1, $2, $3, true)`, [
    id,
    `${first} ${last}`,
    email
  ]);
  await sql(
    `insert into auth_account (id, "accountId", "providerId", "userId", password)
     select $1, $2, 'credential', $2, password from auth_account
     where "userId" = (select id from "user" where email = 'ada@example.com')`,
    [randomUUID(), id]
  );
  await sql(
    `insert into membership (id, account_id, user_id, role, source)
     select $1, id, $2, 'member', 'manual' from account where slug = 'parks'`,
    [randomUUID(), id]
  );
  return { id, email, name: `${first} ${last}` };
}

async function resetLink(userId: string, expiresInMs = 60 * 60 * 1000) {
  const token = randomUUID();
  const hash = createHash("sha256").update(token).digest("hex");
  await sql(
    `insert into verification (id, identifier, value, "expiresAt") values ($1, $2, $3, $4)`,
    [randomUUID(), `password-reset:${hash}`, userId, new Date(Date.now() + expiresInMs)]
  );
  return `/reset-password/${token}`;
}

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (item) => item.impact === "serious" || item.impact === "critical"
  );
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
}

async function signIn(page: Page, email: string, secret = password) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(secret);
  await form.getByRole("button", { name: "Sign in" }).click();
}

async function signInOk(page: Page, email: string, secret = password) {
  await signIn(page, email, secret);
  await expect(page).not.toHaveURL(/\/sign-in/);
}

/** On a phone the sidebar is behind the Menu button. Open it for the check, then close it again. */
async function inShell(page: Page, check: () => Promise<void>) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  const folded = await menu.isVisible();
  if (folded) await menu.click();
  await check();
  // The sidebar covers the middle of the overlay, so click its uncovered right edge.
  if (folded) {
    await page.getByRole("button", { name: "Close menu" }).click({ position: { x: 360, y: 300 } });
  }
}

async function openProfile(page: Page, name: string) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("button", { name }).click();
  await page.getByRole("menuitem", { name: "Profile" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
}

type Upload = { name: string; mimeType: string; buffer: Buffer };

/** React clears the file field when the previous submit settles, so choose again if that raced. */
async function upload(page: Page, file: Upload, expected: string | RegExp) {
  await expect(async () => {
    await page.getByLabel("Choose a photo").setInputFiles(file);
    await page.getByRole("button", { name: "Upload photo" }).click();
    await expect(page.getByText(expected)).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
}

async function resetRows(email: string) {
  return sql(
    `select v.id from verification v join "user" u on u.id = v.value
     where v.identifier like 'password-reset:%' and u.email = $1`,
    [email]
  );
}

const sentMessage = /a reset link is on its way/;

test("forgot password answers the same for an unknown address and a known one, and emails no password", async ({
  page
}) => {
  const person = await createPerson("Robin", "Shah");
  for (const email of ["nobody-here@example.com", person.email]) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await expect(page).toHaveURL(/\/sign-in\?reset=sent/);
    await expect(page.getByText(sentMessage)).toBeVisible();
  }
  await expect.poll(async () => (await resetRows(person.email)).length).toBe(1);
  expect(
    await sql(`select 1 from verification v where v.identifier like 'password-reset:%'
      and v.value not in (select id from "user")`)
  ).toHaveLength(0);
  await signInOk(page, person.email);
});

test("a reset link sets a new password once, signs out other sessions, and cannot be reused", async ({
  browser
}) => {
  const person = await createPerson("Robin", "Shah");
  const elsewhere = await browser.newContext();
  const other = await elsewhere.newPage();
  await signInOk(other, person.email);

  const link = await resetLink(person.id);
  const page = await (await browser.newContext()).newPage();
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await expectAccessible(page);
  await expect(page.getByLabel("New password", { exact: true })).toHaveAttribute(
    "autocomplete",
    "new-password"
  );
  await expect(page.getByLabel("Confirm new password")).toHaveAttribute(
    "autocomplete",
    "new-password"
  );

  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill("not-the-same-password");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByText("The two passwords do not match.")).toBeVisible();

  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill(newPassword);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page).toHaveURL(/\/sign-in\?reset=done/);
  await expect(page.getByText("Your password is changed.")).toBeVisible();

  await other.reload();
  await expect(other).toHaveURL(/\/sign-in/);
  await elsewhere.close();

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This reset link does not work" })).toBeVisible();

  await signIn(page, person.email);
  await expect(page.getByText("That sign-in did not work.")).toBeVisible();
  await signInOk(page, person.email, newPassword);
  await page.close();
});

test("an expired or made-up reset link is refused", async ({ page }) => {
  const person = await createPerson("Robin", "Shah");
  await page.goto(await resetLink(person.id, -1000));
  await expect(page.getByRole("heading", { name: "This reset link does not work" })).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
  await page.goto("/reset-password/made-up-token");
  await expect(page.getByRole("heading", { name: "This reset link does not work" })).toBeVisible();
  await signInOk(page, person.email);
});

test("a weak password is refused and the link keeps working", async ({ page }) => {
  const person = await createPerson("Robin", "Shah");
  const link = await resetLink(person.id);
  await page.goto(link);
  // The browser enforces the minimum length first, so lift it to reach the server's rule.
  await page.getByLabel("New password", { exact: true }).evaluate((input) => {
    (input as HTMLInputElement).minLength = 0;
  });
  await page.getByLabel("Confirm new password").evaluate((input) => {
    (input as HTMLInputElement).minLength = 0;
  });
  await page.getByLabel("New password", { exact: true }).fill("short");
  await page.getByLabel("Confirm new password").fill("short");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByText("The password must be at least 12 characters.")).toBeVisible();
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
});

test("a person edits their name and changes their password from the profile", async ({ page }) => {
  const person = await createPerson("Pat", "Rivera");
  await signInOk(page, person.email);
  await openProfile(page, person.name);
  await expect(page.getByLabel("Email")).toHaveValue(person.email);
  await expect(page.getByLabel("Email")).toHaveAttribute("readonly", "");
  await expect(page.getByLabel("First name")).toHaveValue("Pat");
  await expect(page.getByLabel("Last name")).toHaveValue("Rivera");
  await expectAccessible(page);

  await page.getByLabel("First name").fill("Patricia");
  await page.getByLabel("Last name").fill("Rivera Díaz");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Your name is saved.")).toBeVisible();
  await expect(page.getByLabel("First name")).toHaveValue("Patricia");
  await inShell(page, () =>
    expect(page.getByTestId("user-menu")).toContainText("Patricia Rivera Díaz")
  );
  expect(await sql(`select name from "user" where id = $1`, [person.id])).toEqual([
    { name: "Patricia Rivera Díaz" }
  ]);

  await page.getByLabel("First name").fill("   ");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Enter a first name.")).toBeVisible();
  expect(await sql(`select name from "user" where id = $1`, [person.id])).toEqual([
    { name: "Patricia Rivera Díaz" }
  ]);

  await page.getByLabel("Current password").fill("not-my-password-at-all");
  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill(newPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("The current password is not right.")).toBeVisible();

  await page.getByLabel("Current password").fill(password);
  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill(newPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Your password is changed.")).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, person.email);
  await expect(page.getByText("That sign-in did not work.")).toBeVisible();
  await signInOk(page, person.email, newPassword);
});

test("the user menu holds Profile, Security, and Sign out, and the sidebar has no separate links for them", async ({
  page
}) => {
  const person = await createPerson("Pat", "Rivera");
  await signInOk(page, person.email);
  await inShell(page, async () => {
    const nav = page.getByRole("complementary");
    await expect(nav.getByRole("link", { name: /^(Profile|Security)$/ })).toHaveCount(0);
    await expect(nav.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    const trigger = page.getByTestId("user-menu");
    await expect(trigger).toContainText(person.name);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("menuitem")).toHaveText(["Profile", "Security", "Sign out"]);
    await expect(page.getByRole("menuitem", { name: "Profile" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Profile" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Security" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Profile" })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByTestId("user-menu").click();
  await page.getByRole("menuitem", { name: "Security" }).click();
  await expect(page).toHaveURL(/\/profile#security$/);
  await expect(page.getByRole("heading", { name: "Security", level: 2 })).toBeInViewport();
  await expect(page.getByLabel("Current password")).toBeVisible();

  if (await menu.isVisible()) await menu.click();
  await page.getByTestId("user-menu").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/sign-in/);
});

test("the profile sends a reset link to the signed-in person's own address", async ({ page }) => {
  const person = await createPerson("Pat", "Rivera");
  await signInOk(page, person.email);
  await openProfile(page, person.name);
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByText(sentMessage)).toBeVisible();
  await expect.poll(async () => (await resetRows(person.email)).length).toBe(1);
});

test("the avatar is initials until a photo is uploaded, refuses SVG and large files, and can be removed", async ({
  page
}) => {
  const person = await createPerson("Pat", "Rivera");
  await signInOk(page, person.email);
  await openProfile(page, person.name);
  const shellLink = page.getByTestId("user-menu");
  await inShell(page, async () => {
    await expect(shellLink).toContainText("PR");
    await expect(shellLink.locator("img")).toHaveCount(0);
  });
  expect((await page.request.get("/profile/avatar")).status()).toBe(404);

  const input = page.getByLabel("Choose a photo");
  await upload(
    page,
    {
      name: "logo.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>")
    },
    "SVG is not accepted"
  );
  expect((await page.request.get("/profile/avatar")).status()).toBe(404);

  await input.setInputFiles({
    name: "big.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(600 * 1024, 1)
  });
  expect(await input.evaluate((el) => (el as HTMLInputElement).validationMessage)).toContain(
    "512 KB"
  );

  await upload(
    page,
    { name: "not-an-image.png", mimeType: "image/png", buffer: Buffer.from("plain text") },
    "Use a PNG, JPEG, GIF, or WebP image."
  );
  expect((await page.request.get("/profile/avatar")).status()).toBe(404);

  await upload(
    page,
    { name: "me.png", mimeType: "image/png", buffer: png },
    "Your photo is updated."
  );
  await inShell(page, () =>
    expect(shellLink.locator("img")).toHaveAttribute("src", /^\/profile\/avatar\?v=/)
  );
  await expect(page.locator("main img")).toHaveAttribute("src", /^\/profile\/avatar\?v=/);
  const served = await page.request.get("/profile/avatar");
  expect(served.status()).toBe(200);
  expect(served.headers()["content-type"]).toBe("image/png");
  expect(served.headers()["x-content-type-options"]).toBe("nosniff");
  expect(Buffer.from(await served.body()).equals(png)).toBe(true);

  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(page.getByText("Your photo is removed.")).toBeVisible();
  await inShell(page, async () => {
    await expect(shellLink).toContainText("PR");
    await expect(shellLink.locator("img")).toHaveCount(0);
  });
  expect((await page.request.get("/profile/avatar")).status()).toBe(404);
});

test("people can only see and change themselves", async ({ browser, page }) => {
  const first = await createPerson("Pat", "Rivera");
  const second = await createPerson("Quinn", "Ortiz");
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/sign-in/);
  expect((await page.request.get("/profile/avatar")).status()).toBe(404);

  await signInOk(page, first.email);
  await openProfile(page, first.name);
  await upload(
    page,
    { name: "me.png", mimeType: "image/png", buffer: png },
    "Your photo is updated."
  );
  await page.getByLabel("First name").fill("Patricia");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Your name is saved.")).toBeVisible();

  const context = await browser.newContext();
  const other = await context.newPage();
  await signInOk(other, second.email);
  await other.goto("/profile");
  await expect(other.getByLabel("First name")).toHaveValue("Quinn");
  await expect(other.getByLabel("Email")).toHaveValue(second.email);
  expect((await other.request.get("/profile/avatar")).status()).toBe(404);
  expect((await other.request.get(`/profile/avatar?userId=${first.id}`)).status()).toBe(404);
  await other.getByLabel("First name").fill("Quincy");
  await other.getByRole("button", { name: "Save name" }).click();
  await expect(other.getByText("Your name is saved.")).toBeVisible();
  await context.close();

  const rows = await sql<{ id: string; name: string; avatar_key: string | null }>(
    `select id, name, avatar_key from "user" where id in ($1, $2)`,
    [first.id, second.id]
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  expect(byId.get(first.id)?.name).toBe("Patricia Rivera");
  expect(byId.get(first.id)?.avatar_key).toContain(`avatars/${first.id}/`);
  expect(byId.get(second.id)?.name).toBe("Quincy Ortiz");
  expect(byId.get(second.id)?.avatar_key).toBeNull();
});
