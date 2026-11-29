import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
const storageDir = process.env.FS_STORAGE_DIR ?? "/tmp/flagstage-e2e-storage";
const livePort = process.env.DEV_SITES_PORT ?? "8088";

async function seedSite(stamp: string) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const account = await client.query<{ id: string }>("select id from account where slug = $1", [
      "parks"
    ]);
    const accountId = account.rows[0]?.id;
    if (!accountId) throw new Error("Parks account is missing.");
    const siteId = randomUUID();
    const snapId = randomUUID();
    const slug = `dom-${stamp.slice(-6)}`;
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const src = join(storageDir, prefix, "src");
    mkdirSync(join(src, ".flagstage"), { recursive: true });
    writeFileSync(
      join(src, "index.html"),
      "<!doctype html><html><head><title>Home</title></head><body><h1>Domains home</h1></body></html>"
    );
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [siteId, accountId, `Domains site ${stamp.slice(-6)}`, slug, "https://domains.example"]
    );
    await client.query(
      `insert into snapshot (id, site_id, kind, storage_prefix, file_count, bytes)
       values ($1, $2, 'import', $3, 1, 100)`,
      [snapId, siteId, prefix]
    );
    await client.query(
      "update site set current_snapshot_id = $1, draft_snapshot_id = $1 where id = $2",
      [snapId, siteId]
    );
    return { siteId, slug };
  } finally {
    await client.end();
  }
}

async function signIn(page: Page, email = "e2e@example.com") {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
}

async function still(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

function row(page: Page, text: string) {
  return page.getByRole("row").filter({ hasText: text });
}

async function openActions(page: Page, text: string, action: string) {
  const target = row(page, text);
  await target.getByLabel(`Actions for ${text}`).click();
  await target.getByRole("button", { name: action, exact: true }).click();
}

test("Domains has DNS, Routing and Redirects, and routes go through pending and apply", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const { siteId, slug } = await seedSite(stamp);
  const domain = `/a/parks/sites/${siteId}/settings/domain`;
  await signIn(page);

  await page.goto(`/a/parks/sites/${siteId}/domain`);
  await expect(page).toHaveURL(/\/settings\/domain$/);
  await expect(page.getByRole("heading", { name: "Domains", level: 2 })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Domains", exact: true });
  await expect(tabs.getByRole("link")).toHaveText(["DNS", "Routing", "Redirects"]);
  await expect(tabs.getByRole("link", { name: "DNS" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Hostname")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add hostname" })).toBeVisible();
  await still(page, testInfo, "domains-dns");

  await tabs.getByRole("link", { name: "Routing" }).click();
  await expect(page).toHaveURL(/tab=routing/);
  await expect(page.getByText("No routes yet.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Apply changes" })).toHaveCount(0);
  await expect(page.getByLabel("Hostname")).toHaveValue(new RegExp(`^${slug}\\.`));
  await expect(page.locator("#content aside")).toHaveCount(0);

  await page.getByRole("link", { name: "+ Add route" }).click();
  const add = page.getByRole("form", { name: "Add route" });
  await add.getByLabel("Path").fill("/app");
  await add.getByLabel("Destination origin").fill("https://app.example.com/base");
  await add.getByRole("button", { name: "Save route" }).click();
  await expect(page.getByText(/Use an address such as https:\/\/app.example.com/)).toBeVisible();
  await expect(add.getByLabel("Destination origin")).toHaveValue("https://app.example.com/base");

  await add.getByLabel("Destination origin").fill("https://app.example.com");
  await add.getByRole("button", { name: "Save route" }).click();
  await expect(row(page, "/app")).toContainText("Pending");

  await page.getByRole("link", { name: "+ Add route" }).click();
  await page.getByRole("form", { name: "Add route" }).getByLabel("Path").fill("/app");
  await page
    .getByRole("form", { name: "Add route" })
    .getByLabel("Destination origin")
    .fill("https://other.example.com");
  await page.getByRole("button", { name: "Save route" }).click();
  await expect(page.getByText("/app already has a route. Edit it instead.")).toBeVisible();

  await page.getByRole("form", { name: "Add route" }).getByLabel("Path").fill("/docs/*");
  await page
    .getByRole("form", { name: "Add route" })
    .getByLabel("Destination origin")
    .fill("https://docs.example.org");
  await page.getByRole("button", { name: "Save route" }).click();
  await expect(row(page, "/docs/*")).toContainText("Pending");
  const bar = page.getByRole("region", { name: "Apply changes" });
  await expect(bar).toContainText("2 changes are waiting.");
  await still(page, testInfo, "domains-routing-two-pending");

  await openActions(page, "/docs/*", "Disable");
  await expect(row(page, "/docs/*")).toContainText("Disabled");
  await row(page, "/app").getByLabel("Actions for /app").click();
  await row(page, "/app").getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Destination origin").fill("https://portal.example.com");
  await page.getByRole("button", { name: "Save route" }).click();
  await expect(row(page, "/app")).toContainText("https://portal.example.com");

  await bar.getByRole("button", { name: "Apply changes" }).click();
  await expect(page.getByText("Applied. The site is live with these changes.")).toBeVisible({
    timeout: 60_000
  });
  await expect(row(page, "/app")).toContainText("Applied");
  await expect(row(page, "/docs/*")).toContainText("Applied");
  await expect(page.getByRole("region", { name: "Apply changes" })).toHaveCount(0);

  await openActions(page, "/docs/*", "Delete");
  await expect(row(page, "/docs/*")).toHaveCount(0);
  await expect(page.getByText(/Removed and still live until applied/)).toContainText("/docs/*");
  await expect(page.getByRole("region", { name: "Apply changes" })).toContainText(
    "1 change is waiting."
  );
  await page.getByRole("button", { name: "Apply changes" }).click();
  await expect(page.getByText("Applied. The site is live with these changes.")).toBeVisible({
    timeout: 60_000
  });
  await expect(page.getByRole("region", { name: "Apply changes" })).toHaveCount(0);

  await tabs.getByRole("link", { name: "Redirects" }).click();
  await expect(page).toHaveURL(/tab=redirects/);
  await expect(page.getByText("No redirects yet.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Routes" })).toHaveCount(0);

  await page.getByRole("link", { name: "+ Add redirect" }).click();
  const redirect = page.getByRole("form", { name: "Add redirect" });
  await redirect.getByLabel("From").fill("/go/*");
  await redirect.getByLabel("To").fill("https://$1");
  await redirect.getByRole("button", { name: "Save redirect" }).click();
  await expect(page.getByText(/cannot fill in the host of "https:\/\/\$1"/)).toBeVisible();
  await expect(redirect.getByLabel("From")).toHaveValue("/go/*");

  await redirect.getByLabel("To").fill("https://example.org/$1");
  await redirect.getByRole("button", { name: "Save redirect" }).click();
  await expect(row(page, "/go/*")).toContainText("https://example.org/$1");
  await expect(row(page, "/go/*")).toContainText("Pending");

  await page.getByRole("link", { name: "+ Add redirect" }).click();
  await page.getByRole("form", { name: "Add redirect" }).getByLabel("From").fill("/old");
  await page.getByRole("form", { name: "Add redirect" }).getByLabel("To").fill("/new?ref=old");
  await page.getByRole("form", { name: "Add redirect" }).getByLabel("Status").selectOption("302");
  await page.getByRole("button", { name: "Save redirect" }).click();
  await expect(row(page, "/old")).toContainText("302");

  await page.getByRole("link", { name: "+ Add redirect" }).click();
  await page.getByRole("form", { name: "Add redirect" }).getByLabel("From").fill("/gone-soon");
  await page.getByRole("form", { name: "Add redirect" }).getByLabel("To").fill("/elsewhere");
  await page.getByRole("button", { name: "Save redirect" }).click();
  await openActions(page, "/gone-soon", "Delete");
  await expect(row(page, "/gone-soon")).toHaveCount(0);

  await row(page, "/old").getByLabel("Actions for /old").click();
  await row(page, "/old").getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Status").selectOption("301");
  await page.getByRole("button", { name: "Save redirect" }).click();
  await expect(row(page, "/old")).toContainText("301");

  const options = page.getByRole("form", { name: "Redirect options" });
  await options.getByLabel("Keep the query string").uncheck();
  await options.getByRole("button", { name: "Save options" }).click();
  await expect(page.getByText("Saved to your draft. Apply changes to put it live.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Apply changes" })).toContainText(
    "3 changes are waiting."
  );
  await still(page, testInfo, "domains-redirects-pending");

  await page.getByRole("button", { name: "Apply changes" }).click();
  await expect(page.getByText("Applied. The site is live with these changes.")).toBeVisible({
    timeout: 60_000
  });
  await expect(row(page, "/go/*")).toContainText("Applied");
  await expect(row(page, "/old")).toContainText("Applied");
  await still(page, testInfo, "domains-redirects-applied");

  const live = `http://${slug}.localhost:${livePort}`;
  const exact = await page.request.get(`${live}/old?utm=a`, { maxRedirects: 0 });
  expect(exact.status()).toBe(301);
  expect(exact.headers().location).toBe("/new?ref=old");
  const wildcard = await page.request.get(`${live}/go/docs/start`, { maxRedirects: 0 });
  expect(wildcard.status()).toBe(301);
  expect(wildcard.headers().location).toBe("https://example.org/docs/start");

  await page.goto(`${domain}?tab=routing`);
  await expect(row(page, "/app")).toContainText("https://portal.example.com");
  await expect(page.getByRole("region", { name: "Apply changes" })).toHaveCount(0);
});

test("only a site owner or an account admin can see or change the domain", async ({ page }) => {
  // A viewer, and an editor, who can publish but cannot change redirects or routes.
  for (const email of ["riley.chen@example.com", "sam.patel@example.com"]) {
    await signIn(page, email);
    await expect(page).toHaveURL(/\/a\/acme-events\/sites\/([^/]+)/);
    const siteId = page.url().match(/\/sites\/([^/?]+)/)?.[1] ?? "";
    expect(siteId).not.toBe("");
    const domain = `/a/acme-events/sites/${siteId}/settings/domain`;

    for (const tab of ["dns", "routing", "redirects"]) {
      await page.goto(`${domain}?tab=${tab}`);
      await expect(page.getByRole("heading", { name: "Domains", level: 2 })).toBeVisible();
      await expect(
        page.getByText("Only a site owner or an account admin can view or change the domain.")
      ).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Domains", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add hostname" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "+ Add route" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Apply changes" })).toHaveCount(0);
    }

    for (const [plugin, tab] of [
      ["redirects", "redirects"],
      ["origin-routes", "routing"]
    ]) {
      await page.goto(`/a/acme-events/sites/${siteId}/plugins/${plugin}`);
      await expect(page).toHaveURL(new RegExp(`/settings/domain\\?tab=${tab}$`));
      await expect(page.getByRole("navigation", { name: "Domains", exact: true })).toHaveCount(0);
    }
    await page.context().clearCookies();
  }
});

test("a site owner and an account admin both see all three tabs", async ({ page }) => {
  for (const email of ["jordan.lee@example.com", "alex.morgan@example.com"]) {
    await signIn(page, email);
    await expect(page).toHaveURL(/\/a\/acme-events\/sites\/([^/]+)/);
    const siteId = page.url().match(/\/sites\/([^/?]+)/)?.[1] ?? "";
    expect(siteId).not.toBe("");
    const domain = `/a/acme-events/sites/${siteId}/settings/domain`;
    await page.goto(`${domain}?tab=routing`);
    const tabs = page.getByRole("navigation", { name: "Domains", exact: true });
    await expect(tabs.getByRole("link")).toHaveText(["DNS", "Routing", "Redirects"]);
    await expect(page.getByRole("link", { name: "+ Add route" })).toBeVisible();
    await page.goto(`${domain}?tab=redirects`);
    await expect(page.getByRole("link", { name: "+ Add redirect" })).toBeVisible();
    await page.goto(`${domain}?tab=dns`);
    await expect(page.getByRole("button", { name: "Add hostname" })).toBeVisible();
    await page.context().clearCookies();
  }
});
