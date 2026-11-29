import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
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

const HOME = `<!doctype html><html><head><title>Example Club</title></head><body>
<h1>Example Club</h1>
<!--#scoreboard event="club-open" -->
</body></html>`;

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
    const slug = `board-${stamp.slice(-4)}`;
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const src = join(storageDir, prefix, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "index.html"), HOME);
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [siteId, accountId, `Board site ${stamp.slice(-4)}`, slug, "https://board.example"]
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

function fetchLive(host: string, path: string): Promise<{ status: number; body: string }> {
  const port = Number(process.env.DEV_SITES_PORT ?? 8088);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8")
        })
      );
    });
    req.on("error", reject);
    req.end();
  });
}

async function still(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

test("a plugin from the example site repo is listed, turned on per site, and renders on preview and live", async ({
  page,
  request
}, testInfo) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const { siteId, slug } = await seedSite(stamp);
  const base = `/a/parks/sites/${siteId}/plugins`;
  await signIn(page);

  await page.goto(base);
  const row = page.getByRole("listitem").filter({ hasText: "Scoreboard" });
  await expect(row.getByText("Off", { exact: true })).toBeVisible();
  await still(page, testInfo, "site-repo-plugin-listed");

  await row.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();

  await page.getByRole("link", { name: /Scoreboard/ }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/scoreboard$`));
  await expect(page.getByText("The title above each scoreboard.")).toBeVisible();
  await page.getByLabel("Heading").fill("Club Open results");
  await page.getByLabel("Limit").fill("3");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await expect(page.getByLabel("Heading")).toHaveValue("Club Open results");

  const keys = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Server-side keys" }) });
  await expect(keys.getByText("Not set")).toBeVisible();
  await keys.getByLabel("Enter the key").fill("e2e-scores-key");
  await keys.getByRole("button", { name: "Save key" }).click();
  await expect(keys.getByText("Set", { exact: true })).toBeVisible();
  expect(await page.content()).not.toContain("e2e-scores-key");
  await still(page, testInfo, "site-repo-plugin-settings");

  const preview = await page.request.get(`/sites/${siteId}/live/`);
  expect(preview.status()).toBe(200);
  const previewHtml = await preview.text();
  expect(previewHtml).toContain(
    '<section class="scoreboard" data-event="club-open" data-limit="3">'
  );
  expect(previewHtml).toContain("<h2>Club Open results</h2>");
  expect(previewHtml).not.toContain("<!--#scoreboard");

  await page.goto(`/a/parks/sites/${siteId}/edit`);
  await page.getByRole("button", { name: "Publish now", exact: true }).click();
  await expect(page.getByRole("button", { name: "Publish now", exact: true })).toHaveCount(0, {
    timeout: 60_000
  });

  await expect(async () => {
    const live = await fetchLive(`${slug}.localhost`, "/");
    expect(live.status).toBe(200);
    expect(live.body).toContain(
      '<section class="scoreboard" data-event="club-open" data-limit="3">'
    );
    expect(live.body).toContain("<h2>Club Open results</h2>");
    expect(live.body).toContain("/_flagstage/islands.js");
    expect(live.body).not.toContain("e2e-scores-key");
  }).toPass();

  const loader = await fetchLive(`${slug}.localhost`, "/_flagstage/islands.js");
  expect(loader.status).toBe(200);
  expect(loader.body).toContain(`/p/${siteId}/scoreboard/results/`);
  expect(loader.body).not.toContain("e2e-scores-key");

  await page.goto(`${base}/scoreboard`);
  await expect(page.getByLabel("Heading")).toHaveValue("Club Open results");
  const unknown = await request.get(`/p/${siteId}/scoreboard/nothing`);
  expect(unknown.status()).toBe(404);
});
