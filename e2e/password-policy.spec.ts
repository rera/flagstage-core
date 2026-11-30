import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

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
const strong = "violet-granite-umbrella-42";

async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
}

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

async function invitationLink(name: string) {
  const token = randomUUID();
  const email = `${name.toLowerCase().replace(/\s+/g, ".")}.${token.slice(0, 8)}@example.com`;
  const [account] = await sql<{ id: string }>(`select id from account order by name limit 1`);
  await sql(
    `insert into invitation (id, account_id, email, role, token_hash, expires_at, status, person_name)
     values ($1, $2, $3, 'account_admin', $4, $5, 'pending', $6)`,
    [randomUUID(), account?.id, email, digest(token), new Date(Date.now() + 60 * 60 * 1000), name]
  );
  return { path: `/invitations/${token}`, email };
}

async function resetLink(first: string, last: string) {
  const id = randomUUID();
  const email = `${first}.${last}.${id.slice(0, 8)}@example.com`.toLowerCase();
  await sql(`insert into "user" (id, name, email, "emailVerified") values ($1, $2, $3, true)`, [
    id,
    `${first} ${last}`,
    email
  ]);
  const token = randomUUID();
  await sql(
    `insert into verification (id, identifier, value, "expiresAt") values ($1, $2, $3, $4)`,
    [randomUUID(), `password-reset:${digest(token)}`, id, new Date(Date.now() + 60 * 60 * 1000)]
  );
  return { path: `/reset-password/${token}`, email };
}

type Screen = {
  password: Locator;
  confirm: Locator;
  submit: Locator;
  requirement: (name: RegExp) => Locator;
};

function screen(page: Page, labels: { password: string; confirm: string; submit: string }): Screen {
  return {
    password: page.getByLabel(labels.password, { exact: true }),
    confirm: page.getByLabel(labels.confirm, { exact: true }),
    submit: page.getByRole("button", { name: labels.submit }),
    requirement: (name) => page.getByRole("listitem").filter({ hasText: name })
  };
}

const invite = {
  password: "Password",
  confirm: "Confirm password",
  submit: "Set password and accept"
};
const reset = { password: "New password", confirm: "Confirm new password", submit: "Set password" };

async function expectMet(item: Locator, met: boolean) {
  await expect(item).toContainText(met ? "Met:" : "Not met:");
}

async function runChecklist(page: Page, ui: Screen, name: string) {
  const length = ui.requirement(/characters long/);
  const context = ui.requirement(/name or email/);
  const common = ui.requirement(/commonly used/);
  const rating = ui.requirement(/strength rating/);
  const match = ui.requirement(/Match in both fields/);

  await expect(ui.submit).toBeDisabled();
  for (const item of [length, context, common, rating, match]) await expectMet(item, false);

  await ui.password.fill("short");
  await expectMet(length, false);
  await expectMet(context, true);
  await expect(ui.submit).toBeDisabled();

  await ui.password.fill(`violet-${name}-granite`);
  await expectMet(length, true);
  await expectMet(context, false);
  await expect(ui.submit).toBeDisabled();

  await ui.password.fill("1q2w3e4r5t6y");
  await expectMet(common, false);

  await ui.password.fill("bluebluebluebluebl");
  await expectMet(length, true);
  await expectMet(context, true);
  await expectMet(common, true);
  await expectMet(rating, false);
  await expect(page.getByText(/^Strength:/)).toContainText(/Weak|Too weak|Fair/);

  await ui.password.fill(strong);
  for (const item of [length, context, common, rating]) await expectMet(item, true);
  await expect(page.getByText(/^Strength:/)).toContainText("Strong");
  await expectMet(match, false);
  await expect(ui.submit).toBeDisabled();

  await ui.confirm.fill(strong.slice(0, -1));
  await expect(page.getByText("The two passwords do not match.")).toBeVisible();
  await expect(ui.confirm).toHaveAttribute("aria-invalid", "true");
  await expectMet(match, false);
  await expect(ui.submit).toBeDisabled();

  await ui.confirm.fill(strong);
  await expect(page.getByText("The two passwords do not match.")).toHaveCount(0);
  await expectMet(match, true);
  await expect(ui.submit).toBeEnabled();

  await ui.password.fill("violet-granite-umbrella-4");
  await expect(ui.submit).toBeDisabled();
}

test("the invitation page ticks each requirement as the password is typed", async ({
  browser,
  baseURL
}) => {
  const { path, email } = await invitationLink("Mia Park");
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Set your password" })).toBeVisible();

  const address = page.getByLabel("Email");
  await expect(address).toHaveValue(email);
  await expect(address).toHaveAttribute("type", "email");
  await expect(address).toHaveAttribute("name", "email");
  await expect(address).toHaveAttribute("autocomplete", "username");
  await expect(address).toHaveAttribute("readonly", "");
  await expect(page.getByLabel("Name")).toHaveValue("Mia Park");

  const ui = screen(page, invite);
  for (const field of [ui.password, ui.confirm]) {
    await expect(field).toHaveAttribute("autocomplete", "new-password");
    await expect(field).toHaveAttribute("passwordrules", "minlength: 12; maxlength: 128;");
  }
  await runChecklist(page, ui, "MiaPark");
  await context.close();
});

test("the checklist keeps the name field in step", async ({ browser, baseURL }) => {
  const { path } = await invitationLink("Mia Park");
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(path);
  const ui = screen(page, invite);
  await ui.password.fill("violet-Zanzibar-granite");
  await expectMet(ui.requirement(/name or email/), true);
  await page.getByLabel("Name").fill("Zanzibar Jones");
  await expectMet(ui.requirement(/name or email/), false);
  await page.getByLabel("Name").fill("Pat Lee");
  await expectMet(ui.requirement(/name or email/), true);
  await context.close();
});

test("the reset page uses the same checklist and rules", async ({ browser, baseURL }) => {
  const { path, email } = await resetLink("Robin", "Shah");
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue(email);
  await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "username");

  const ui = screen(page, reset);
  await runChecklist(page, ui, "RobinShah");
  await context.close();
});

test("a password can be shown and hidden, and pasted", async ({ browser, baseURL }) => {
  const { path } = await invitationLink("Mia Park");
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(path);
  const ui = screen(page, invite);
  await ui.password.fill(strong);
  await ui.confirm.fill(strong);
  await expect(ui.password).toHaveAttribute("type", "password");
  const toggle = page.getByRole("button", { name: "Show password" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(ui.password).toHaveAttribute("type", "text");
  await expect(ui.confirm).toHaveAttribute("type", "text");
  await expect(page.getByRole("button", { name: "Hide password" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(ui.password).toHaveAttribute("type", "password");
  await expect(ui.password).toHaveValue(strong);
  await context.close();
});

test("the server refuses a password the page would have blocked", async ({ browser, baseURL }) => {
  const { path } = await invitationLink("Mia Park");
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(path);
  const ui = screen(page, invite);
  await ui.password.fill("1q2w3e4r5t6y");
  await ui.confirm.fill("1q2w3e4r5t6y");
  await expect(ui.submit).toBeDisabled();
  await ui.submit.evaluate((button) => {
    (button as HTMLButtonElement).disabled = false;
  });
  await ui.submit.click();
  await expect(
    page.getByText("That password is too common. Choose one that is harder to guess.")
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set your password" })).toBeVisible();
  await context.close();
});

test("the password screens have no serious accessibility violations", async ({
  browser,
  baseURL
}) => {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  for (const link of [
    (await invitationLink("Mia Park")).path,
    (await resetLink("Robin", "Shah")).path
  ]) {
    await page.goto(link);
    await page
      .getByLabel(/password/i)
      .first()
      .fill(strong);
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter(
      (item) => item.impact === "serious" || item.impact === "critical"
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
  }
  await context.close();
});
