import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "./test";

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
const SECRET = "e2e-admin-key";

async function seedSite(stamp: string, plugins: object | null) {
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
    const slug = `plug-${stamp.slice(-4)}`;
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const src = join(storageDir, prefix, "src");
    mkdirSync(join(src, ".flagstage"), { recursive: true });
    writeFileSync(
      join(src, "index.html"),
      "<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1></body></html>"
    );
    if (plugins) {
      writeFileSync(join(src, ".flagstage", "plugins.json"), JSON.stringify(plugins));
    }
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [siteId, accountId, `Plugin site ${stamp.slice(-4)}`, slug, "https://plugins.example"]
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

test("the Plugins page lists every registered plugin, and a site can turn one on and set it up", async ({
  page
}, testInfo) => {
  const stamp = Date.now().toString(36);
  const { siteId } = await seedSite(stamp, null);
  const base = `/a/parks/sites/${siteId}/plugins`;
  await signIn(page);

  await page.goto(base);
  await expect(page.getByRole("heading", { name: "Plugins", level: 1 })).toBeVisible();
  const forms = page.getByRole("listitem").filter({ hasText: "Forms" });
  await expect(forms.getByText("On", { exact: true })).toBeVisible();
  const connector = page.getByRole("listitem").filter({ hasText: "Example connector" });
  await expect(connector.getByText("Off", { exact: true })).toBeVisible();
  const notice = page
    .getByRole("listitem")
    .filter({ hasText: "A short notice that a page places" });
  await expect(notice.getByText("Notice", { exact: true })).toBeVisible();
  await expect(notice.getByText("Off", { exact: true })).toBeVisible();
  await still(page, testInfo, "plugins-list-dynamic");

  await connector.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "Example connector" })
      .getByText("On", { exact: true })
  ).toBeVisible();

  await page.getByRole("link", { name: /Example connector/ }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/example-connector$`));
  await expect(page.getByRole("heading", { name: "Example connector", level: 1 })).toBeVisible();
  await expect(page.getByLabel("App id")).toBeVisible();
  await expect(page.getByText("The partner application id.")).toBeVisible();
  await page.getByLabel("App id").fill("APP123");
  await page.getByLabel("Index name").fill("acme-stories");
  await page.getByLabel("Results per page").fill("24");
  await page.getByLabel("Layout").selectOption("grid");
  await page.getByLabel("Allowed hosts").fill("www.example.com\nexample.com");
  await page.getByLabel("Show images").uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await expect(page.getByLabel("App id")).toHaveValue("APP123");
  await expect(page.getByLabel("Results per page")).toHaveValue("24");
  await expect(page.getByLabel("Layout")).toHaveValue("grid");
  await expect(page.getByLabel("Allowed hosts")).toHaveValue("www.example.com\nexample.com");
  await expect(page.getByLabel("Show images")).not.toBeChecked();
  await still(page, testInfo, "plugin-settings-form");

  await page.getByLabel("Results per page").fill("0");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/resultsPerPage/)).toBeVisible();
  await page.goto(`${base}/example-connector`);
  await expect(page.getByLabel("Results per page")).toHaveValue("24");

  const unknown = await page.goto(`${base}/not-a-plugin`);
  expect(unknown?.status()).toBe(404);
});

test("a server-side key is stored for the site, never shown, and a plugin route uses it", async ({
  page,
  request
}, testInfo) => {
  const stamp = Date.now().toString(36);
  const live = await seedSite(stamp, {
    version: 1,
    plugins: { "example-connector": { enabled: true, settings: {}, source: "manual" } }
  });
  const other = await seedSite(`${stamp}z`, null);
  const base = `/a/parks/sites/${live.siteId}/plugins/example-connector`;
  const route = `/p/${live.siteId}/example-connector/scores/open`;
  await signIn(page);

  await page.goto(base);
  const keys = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Server-side keys" }) });
  await expect(keys.getByText("Not set")).toBeVisible();
  const missing = await request.get(route);
  expect(missing.status()).toBe(503);

  await keys.getByLabel("Enter the key").fill(SECRET);
  await keys.getByRole("button", { name: "Save key" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(keys.getByText("Set", { exact: true })).toBeVisible();
  expect(await page.content()).not.toContain(SECRET);
  await expect(keys.getByLabel("Replace the key")).toHaveValue("");
  await still(page, testInfo, "plugin-secret-set");

  const ok = await request.get(route, {
    headers: { origin: `http://${live.slug}.localhost` }
  });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toEqual({ event: "open", results: ["Item A"] });
  expect(ok.headers()["cache-control"]).toBe("public, max-age=60");
  expect(ok.headers()["access-control-allow-origin"]).toBe(`http://${live.slug}.localhost`);
  expect(JSON.stringify(ok.headers())).not.toContain(SECRET);

  const stranger = await request.get(route, { headers: { origin: "https://evil.example" } });
  expect(stranger.status()).toBe(200);
  expect(stranger.headers()["access-control-allow-origin"]).toBeUndefined();

  const notOn = await request.get(`/p/${other.siteId}/example-connector/scores/open`);
  expect(notOn.status()).toBe(404);
  const unknownRoute = await request.get(`/p/${live.siteId}/example-connector/nothing`);
  expect(unknownRoute.status()).toBe(404);

  await keys.getByRole("button", { name: "Clear" }).click();
  await expect(keys.getByText("Not set")).toBeVisible();
  expect((await request.get(route)).status()).toBe(503);
});

test("Webhooks keeps signing keys hidden and shows each delivery outcome", async ({
  page
}, info) => {
  const mobile = info.project.name === "mobile";
  const viewport = { width: mobile ? 390 : 1280, height: mobile ? 844 : 900 };
  await page.setViewportSize(viewport);
  const { siteId } = await seedSite(Date.now().toString(36), {
    version: 1,
    plugins: { webhooks: { enabled: true, settings: {}, source: "manual" } }
  });
  const capture = async (state: string) => {
    const main = page.getByRole("main");
    const { overflow, extraHeight } = await main.evaluate((el) => ({
      overflow: el.scrollWidth - el.clientWidth,
      extraHeight: el.scrollHeight - el.clientHeight
    }));
    expect(overflow).toBe(0);
    if (process.env.E2E_SHOTS_DIR) {
      // The console scrolls inside main, outside Playwright's full-page capture.
      await page.setViewportSize({ ...viewport, height: viewport.height + extraHeight });
      const name = `webhooks-${mobile ? "mobile" : "desktop"}-${state}.png`;
      await page.screenshot({ path: join(process.env.E2E_SHOTS_DIR, name), fullPage: true });
      await page.setViewportSize(viewport);
    }
  };
  await signIn(page);
  await page.goto(`/a/parks/sites/${siteId}/plugins`);
  const link = page.getByRole("link", { name: /Webhooks/ });
  await expect(link).toContainText("On");
  await capture("plugins");
  await link.click();
  await expect(page.getByText("No endpoints")).toBeVisible();
  await page.getByRole("link", { name: "Add endpoint" }).click();
  const send = page.getByRole("button", { name: "Send test" });
  await expect(send).toBeDisabled();
  await capture("empty");
  await page.getByLabel("Endpoint name").fill("Inbox");
  await page.getByLabel("Endpoint URL").fill("https://example.org/inbox");
  await page.getByLabel("Enter the key").fill(SECRET);
  await page.getByRole("button", { name: "Save key" }).click();
  await expect(send).toBeEnabled();
  await expect(page.getByLabel("Replace the key")).toHaveValue("");
  await page.getByLabel("Form submitted").check();
  await page.getByLabel("Turn on this endpoint").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator('input[name="enabled"]')).toHaveAttribute("checked", "");

  // Seed delivery results without making outbound requests from the browser suite.
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const sent of [true, false]) {
      const summary = sent ? "HTTP 200 OK" : "HTTP 503 Service Unavailable";
      const result = { at: new Date().toISOString(), event: "Form submitted", sent, summary };
      await client.query(
        "update webhook_endpoint set deliveries = $1::jsonb || deliveries where site_id = $2",
        [JSON.stringify([result]), siteId]
      );
      const editor = new URL(page.url());
      editor.searchParams.delete("saved");
      await page.goto(editor.href);
      await expect(page.getByLabel("Form submitted")).toBeChecked();
      await expect(page.getByLabel("Turn on this endpoint")).toBeChecked();
      await expect(page.getByText("Form submitted · " + summary, { exact: true })).toBeVisible();
      await expect(page.locator("section time").first()).not.toBeEmpty();
      expect(await page.content()).not.toContain(SECRET);
      await capture(sent ? "sent" : "failed");
    }
  } finally {
    await client.end();
  }
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(send).toBeDisabled();
  await expect(page.getByLabel("Enter the key")).toBeEmpty();
});
