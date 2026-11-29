import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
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

const PAGE_SIZE = 3;

function post(n: number) {
  const at = new Date(Date.UTC(2026, 5, 1, 12, 0, n)).toISOString();
  const ld = JSON.stringify({
    "@type": "BlogPosting",
    headline: `Update ${n}`,
    datePublished: at,
    description: `Summary ${n}`
  });
  return `<!doctype html><html lang="en"><head><title>Update ${n}</title><script type="application/ld+json">${ld}</script></head><body><main><article><h1>Update ${n}</h1><p>Report from stage ${n}.</p></article></main></body></html>`;
}

const LIVE_PAGE = `<!doctype html><html lang="en"><head><title>Live blog</title></head><body><header>Festival</header><main><h1>Live blog</h1><section data-flagstage-live="final" aria-label="Live posts"></section></main></body></html>`;

const PLUGINS = JSON.stringify({
  version: 1,
  plugins: {
    live: {
      enabled: true,
      settings: { collections: [{ id: "final", pageSize: PAGE_SIZE, pollSeconds: 5 }] },
      source: "manual"
    }
  }
});

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

function writeFile(root: string, path: string, body: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}

function writeFirstSnapshot(prefix: string, first: number) {
  const src = join(storageDir, prefix, "src");
  writeFile(src, "index.html", "<html><head><title>Home</title></head><body>Home</body></html>");
  writeFile(src, "live/final/index.html", LIVE_PAGE);
  for (let n = 1; n <= first; n += 1) writeFile(src, `live/final/p${n}.html`, post(n));
  writeFile(src, ".flagstage/plugins.json", PLUGINS);
  writeFile(
    src,
    ".flagstage/baseline.json",
    JSON.stringify({
      version: 1,
      pages: ["index.html", "live/final/index.html"].map((path) => ({
        path,
        text: [],
        links: [],
        images: [],
        sha256: "0"
      })),
      covered: []
    })
  );
  writeFile(src, ".flagstage/drift.json", JSON.stringify({ version: 1, includes: [] }));
}

test("posts published one after another appear on a live page, once each, and older ones load", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "one browser is enough");
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const slug = `live-${stamp.slice(-6)}`;
  const live = `http://${slug}.localhost:${livePort}`;
  const siteId = randomUUID();
  const firstSnapshot = randomUUID();
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const account = await client.query<{ id: string }>("select id from account where slug = $1", [
      "parks"
    ]);
    const accountId = account.rows[0]?.id;
    if (!accountId) throw new Error("Parks account is missing.");
    const prefix = `snapshots/${siteId}/${firstSnapshot}/`;
    writeFirstSnapshot(prefix, 4);
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone)
       values ($1, $2, $3, $4, $5, 'preview', 'America/New_York')`,
      [siteId, accountId, `Live ${stamp}`, slug, "https://live.example"]
    );
    await client.query(
      `insert into snapshot (id, site_id, kind, storage_prefix, file_count, bytes)
       values ($1, $2, 'import', $3, 8, 4000)`,
      [firstSnapshot, siteId, prefix]
    );
    await client.query(
      `insert into import_run (id, site_id, source_url, status, stats, fidelity_report)
       values ($1, $2, $3, 'preview', $4::jsonb, $5::jsonb)`,
      [
        randomUUID(),
        siteId,
        "https://live.example",
        JSON.stringify({ pages: 6, assets: 0 }),
        JSON.stringify({
          forms: [],
          plugins: [],
          missingAssets: [],
          cssBackgrounds: [],
          uncertain: []
        })
      ]
    );

    await signIn(page);
    await page.goto(`/a/parks/sites/${siteId}`);
    await page.getByRole("button", { name: "Go live" }).click();
    await expect(page.getByRole("main").getByText("Live", { exact: true })).toBeVisible({
      timeout: 60_000
    });

    let previous = { id: firstSnapshot, prefix };
    const publish = async (n: number) => {
      const id = randomUUID();
      const next = `snapshots/${siteId}/${id}/`;
      cpSync(join(storageDir, previous.prefix, "src"), join(storageDir, next, "src"), {
        recursive: true
      });
      writeFile(join(storageDir, next, "src"), `live/final/p${n}.html`, post(n));
      await client.query(
        `insert into snapshot (id, site_id, parent_snapshot_id, kind, storage_prefix, file_count, bytes)
         values ($1, $2, $3, 'edit', $4, $5, 4000)`,
        [id, siteId, previous.id, next, 8 + n]
      );
      await client.query("update site set draft_snapshot_id = $1 where id = $2", [id, siteId]);
      const response = await page.request.post(`/api/sites/${siteId}/publish`, {
        form: { snapshotId: id },
        maxRedirects: 0
      });
      expect(response.status()).toBe(303);
      previous = { id, prefix: next };
    };

    const ids = () =>
      page
        .locator("[data-live-id]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-live-id")));
    const expectedIds = (from: number, to: number) =>
      Array.from({ length: from - to + 1 }, (_, i) => `live/final/p${from - i}.html`);

    await page.goto(`${live}/live/final/`);
    await expect(page.locator("[data-live-id]")).toHaveCount(PAGE_SIZE);
    expect(await ids()).toEqual(expectedIds(4, 2));
    await expect(page.getByRole("link", { name: "Update 4" })).toBeVisible();
    await expect(page.getByText("Report from stage 4.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Older posts" })).toBeVisible();

    const firstFeed = await page.request.get(`${live}/live/final/posts.json`);
    expect(firstFeed.status()).toBe(200);
    expect(firstFeed.headers()["content-type"]).toContain("application/json");

    for (const n of [5, 6, 7]) await publish(n);

    await expect(page.getByRole("link", { name: "Update 7" })).toBeVisible({ timeout: 45_000 });
    await expect
      .poll(async () => (await ids()).slice(0, 3), { timeout: 30_000 })
      .toEqual(expectedIds(7, 5));
    const shown = await ids();
    expect(new Set(shown).size).toBe(shown.length);

    const head = (await (await page.request.get(`${live}/live/final/posts.json`)).json()) as {
      total: number;
      posts: Array<{ id: string }>;
      older: string;
    };
    expect(head.total).toBe(7);
    expect(head.posts.map((item) => item.id)).toEqual(expectedIds(7, 5));
    expect(head.older).toBe("/live/final/posts/2.json");
    const segment = await page.request.get(`${live}${head.older}`);
    expect(segment.status()).toBe(200);

    const older = page.getByRole("button", { name: "Older posts" });
    for (let step = 0; step < 5 && (await older.isVisible()); step += 1) {
      await older.click({ timeout: 3000 }).catch(() => undefined);
    }
    await expect(older).toBeHidden();
    await expect.poll(ids, { timeout: 15_000 }).toEqual(expectedIds(7, 1));

    await publish(8);
    await expect(page.getByRole("link", { name: "Update 8" })).toBeVisible({ timeout: 45_000 });
    await expect.poll(ids, { timeout: 15_000 }).toEqual(expectedIds(8, 1));

    await page
      .screenshot({ path: "/tmp/live-collection.png", fullPage: true })
      .catch(() => undefined);
    mkdirSync("/opt/cursor/artifacts", { recursive: true });
    await page.screenshot({ path: "/opt/cursor/artifacts/live-collection.png", fullPage: true });
  } finally {
    await client.end();
  }
});
