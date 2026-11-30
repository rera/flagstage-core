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
const liveHost = (slug: string) => `${slug}.localhost`;
const livePort = Number(process.env.DEV_SITES_PORT ?? 8088);

const HOME = `<!doctype html><html><head><title>Acme Hardware</title></head><body>
<h1>Acme Hardware</h1>
<!--#notice -->
</body></html>`;

const EXPANDED = '<aside class="notice" data-notice><h2>Opening hours</h2>';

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
    const slug = `notice-${stamp.slice(-4)}`;
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const src = join(storageDir, prefix, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "index.html"), HOME);
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [siteId, accountId, `Notice site ${stamp.slice(-4)}`, slug, "https://notice.example"]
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
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: livePort, path, headers: { host } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8")
          })
        );
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("a plugin loaded from flagstage.config.json changes pages on preview and live, and its browser module runs", async ({
  page
}) => {
  test.setTimeout(180_000);
  const { siteId, slug } = await seedSite(Date.now().toString(36));
  const base = `/a/parks/sites/${siteId}/plugins`;
  await signIn(page);

  await page.goto(base);
  const row = page.getByRole("listitem").filter({ hasText: "Notice" });
  await expect(row.getByText("Off", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();

  await page.getByRole("link", { name: /Notice/ }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/notice$`));
  await expect(page.getByText("The title of the notice.")).toBeVisible();
  await page.getByLabel("Heading").fill("Opening hours");
  await page.getByLabel("Message").fill("Open daily from 9 to 5.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await expect(page.getByLabel("Heading")).toHaveValue("Opening hours");

  const preview = await page.request.get(`/sites/${siteId}/live/`);
  expect(preview.status()).toBe(200);
  const previewHtml = await preview.text();
  expect(previewHtml).toContain(EXPANDED);
  expect(previewHtml).toContain('<p class="notice-message">Open daily from 9 to 5.</p>');
  expect(previewHtml).not.toContain("<!--#notice");

  await page.goto(`/a/parks/sites/${siteId}/edit`);
  await page.getByRole("button", { name: "Publish now", exact: true }).click();
  await expect(page.getByRole("button", { name: "Publish now", exact: true })).toHaveCount(0, {
    timeout: 60_000
  });
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });

  await expect(async () => {
    const live = await fetchLive(liveHost(slug), "/");
    expect(live.status).toBe(200);
    expect(live.body).toContain(EXPANDED);
    expect(live.body).toContain('<p class="notice-message">Open daily from 9 to 5.</p>');
    expect(live.body).not.toContain("<!--#notice");
    expect(live.body).toContain("/_flagstage/islands.js");
  }).toPass();

  const loader = await fetchLive(liveHost(slug), "/_flagstage/islands.js");
  expect(loader.status).toBe(200);
  expect(loader.body).toContain("/_flagstage/m/notice/");

  await page.goto(`http://${liveHost(slug)}:${livePort}/`);
  const notice = page.locator(".notice");
  await expect(notice).toHaveAttribute("data-ready", "true");
  await expect(notice.locator(".notice-status")).toHaveText("Opening hours is ready.");
});
