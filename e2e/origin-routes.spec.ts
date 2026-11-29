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
const originPort = process.env.E2E_FIXTURE_PORT ?? "3999";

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
    const slug = `orig-${stamp.slice(-5)}`;
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const src = join(storageDir, prefix, "src");
    mkdirSync(join(src, ".flagstage"), { recursive: true });
    writeFileSync(
      join(src, "index.html"),
      "<!doctype html><html><head><title>Home</title></head><body><h1>Flagstage home</h1></body></html>"
    );
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [siteId, accountId, `Origin site ${stamp.slice(-5)}`, slug, "https://origin-routes.example"]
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

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

async function still(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

test("a site keeps a path on another origin, and the live host passes the origin's answer through", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const { siteId, slug } = await seedSite(stamp);
  const siteBase = `/a/parks/sites/${siteId}`;
  const live = `http://${slug}.localhost:${livePort}`;
  await signIn(page);

  await page.goto(`${siteBase}/plugins`);
  await expect(page.getByRole("heading", { name: "Plugins", level: 2 })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Origin routes" })).toHaveCount(0);
  await page.goto(`${siteBase}/plugins/origin-routes`);
  await expect(page).toHaveURL(/\/settings\/domain\?tab=routing$/);

  await expect(page.getByRole("heading", { name: "Domains", level: 2 })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Domains", exact: true });
  await expect(tabs.getByRole("link")).toHaveText(["DNS", "Routing", "Redirects"]);
  await expect(tabs.getByRole("link", { name: "Routing" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("No routes yet.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Apply changes" })).toHaveCount(0);

  await page.getByRole("link", { name: "+ Add route" }).click();
  const add = page.getByRole("form", { name: "Add route" });
  await add.getByLabel("Path").fill("/api/*");
  await add.getByLabel("Destination origin").fill("https://10.0.0.1");
  await add.getByRole("button", { name: "Save route" }).click();
  await expect(page.getByText(/Use an address such as https:\/\/app.example.com/)).toBeVisible();
  await expect(add.getByLabel("Path")).toHaveValue("/api/*");

  await add.getByLabel("Destination origin").fill(`http://127.0.0.1:${originPort}`);
  await add.getByRole("button", { name: "Save route" }).click();
  await expect(page.getByText("Saved to your draft. Apply changes to put it live.")).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "/api/*" });
  await expect(row.getByText("Pending", { exact: true })).toBeVisible();
  await expect(row.getByText(`http://127.0.0.1:${originPort}`)).toBeVisible();
  const bar = page.getByRole("region", { name: "Apply changes" });
  await expect(bar).toContainText("1 change is waiting.");
  await still(page, testInfo, "domains-routing-pending");

  await page.reload();
  await expect(page.getByRole("region", { name: "Apply changes" })).toBeVisible();
  await bar.getByRole("button", { name: "Apply changes" }).click();
  await expect(page.getByText("Applied. The site is live with these changes.")).toBeVisible({
    timeout: 60_000
  });
  await expect(
    page.getByRole("row").filter({ hasText: "/api/*" }).getByText("Applied", { exact: true })
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Apply changes" })).toHaveCount(0);
  await still(page, testInfo, "domains-routing-applied");

  const home = await page.request.get(`${live}/`);
  expect(home.status()).toBe(200);
  expect(await home.text()).toContain("Flagstage home");

  const refused = await page.request.get(`${live}/api/scores/open`);
  expect(refused.status()).toBe(403);
  expect(refused.headers()["content-type"]).toBe("application/json");
  expect(await refused.json()).toEqual({ error: "forbidden" });

  const granted = await page.request.get(`${live}/api/scores/open`, {
    headers: { origin: "https://www.example.com", "x-api-key": "e2e-admin-key" }
  });
  expect(granted.status()).toBe(200);
  expect(await granted.json()).toEqual({ event: "open", results: ["Item A"] });

  const missing = await page.request.get(`${live}/api/nothing`);
  expect(missing.status()).toBe(404);
  expect(await missing.text()).toBe("not found");

  const own = await page.request.get(`${live}/about`);
  expect(own.status()).toBe(404);
  expect(await own.text()).toBe("Not found");
});
