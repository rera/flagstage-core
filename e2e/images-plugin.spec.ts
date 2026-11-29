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
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const src = join(storageDir, prefix, "src");
    mkdirSync(join(src, ".flagstage"), { recursive: true });
    writeFileSync(
      join(src, "index.html"),
      '<!doctype html><html><head><title>Home</title></head><body><img src="/assets/photo.png" alt="Photo box"></body></html>'
    );
    writeFileSync(
      join(src, ".flagstage", "assets.json"),
      JSON.stringify({
        version: 1,
        urls: { "https://cdn.example.net/photo.png": "/assets/photo.png" },
        files: {
          "/assets/photo.png": {
            sha256: "00",
            bytes: 10,
            contentType: "image/png",
            width: 1200,
            height: 800
          }
        }
      })
    );
    writeFileSync(
      join(src, ".flagstage", "plugins.json"),
      JSON.stringify({
        version: 1,
        plugins: { images: { enabled: true, settings: {}, source: "import" } }
      })
    );
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [
        siteId,
        accountId,
        `Image site ${stamp.slice(-4)}`,
        `img-${stamp.slice(-4)}`,
        "https://images.example"
      ]
    );
    await client.query(
      `insert into snapshot (id, site_id, kind, storage_prefix, file_count, bytes)
       values ($1, $2, 'import', $3, 3, 100)`,
      [snapId, siteId, prefix]
    );
    await client.query(
      "update site set current_snapshot_id = $1, draft_snapshot_id = $1 where id = $2",
      [snapId, siteId]
    );
    return { siteId };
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

test("a site names the hosts an import copies images from and sets up responsive sizes", async ({
  page
}, testInfo) => {
  const { siteId } = await seedSite(Date.now().toString(36));
  const base = `/a/parks/sites/${siteId}/plugins`;
  await signIn(page);

  await page.goto(base);
  const row = page.getByRole("listitem").filter({ hasText: "Images" });
  await expect(row.getByText("On", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: /Images/ }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/images$`));
  await expect(page.getByRole("heading", { name: "Images", level: 2 })).toBeVisible();
  await expect(page.getByLabel("Sizes")).toHaveValue("(min-width: 960px) 960px, 100vw");
  await expect(page.getByLabel("Eager")).toHaveValue("1");

  const saved = page.getByText("Saved to your draft. Go live to publish the change.");
  // The form may be filled before it is interactive, so fill and save again until the save shows.
  await expect(async () => {
    await page.getByLabel("Rehost hosts").fill("cdn.example.net\nimages.example.org");
    await page.getByLabel("Resizer").fill("https://img.example.com/{width}{src}");
    await page.getByLabel("Providers").fill('[{ "host": "photos.example.net", "param": "width" }]');
    await page.getByLabel("Eager").fill("2");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(saved).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60_000 });

  // Reload until the saved draft is what the page reads.
  await expect(async () => {
    await page.goto(`${base}/images`);
    await expect(page.getByLabel("Rehost hosts")).toHaveValue(
      "cdn.example.net\nimages.example.org",
      { timeout: 5000 }
    );
    await expect(page.getByLabel("Resizer")).toHaveValue("https://img.example.com/{width}{src}", {
      timeout: 5000
    });
    await expect(page.getByLabel("Providers")).toHaveValue(/photos\.example\.net/, {
      timeout: 5000
    });
    await expect(page.getByLabel("Eager")).toHaveValue("2", { timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await still(page, testInfo, "images-plugin-settings");

  await expect(async () => {
    await page.getByLabel("Resizer").fill("https://img.example.com/resize");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(/\{src\} and \{width\}/)).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await expect(async () => {
    await page.goto(`${base}/images`);
    await expect(page.getByLabel("Resizer")).toHaveValue("https://img.example.com/{width}{src}", {
      timeout: 5000
    });
  }).toPass({ timeout: 60_000 });
});
