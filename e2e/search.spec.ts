import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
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
const algoliaPort = process.env.E2E_ALGOLIA_PORT ?? "4010";

const ADMIN_KEY = "e2e-algolia-admin-key-0001";
const SEARCH_KEY = "e2e-algolia-search-key-0002";

const page = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

const PAGES: Record<string, string> = {
  "index.html": page("Home", "<!--#search --><p>Welcome to the club.</p>"),
  "news/open.html": page("Open results", "<p>The Open Garden winner was announced on Sunday.</p>"),
  "news/hours.html": page("Greenhouse hours", "<p>Hours for the greenhouse this week.</p>")
};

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
    const slug = `srch-${stamp.slice(-5)}`;
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const src = join(storageDir, prefix, "src");
    for (const [path, html] of Object.entries(PAGES)) {
      mkdirSync(dirname(join(src, path)), { recursive: true });
      writeFileSync(join(src, path), html);
    }
    mkdirSync(join(src, ".flagstage"), { recursive: true });
    writeFileSync(
      join(src, ".flagstage", "plugins.json"),
      JSON.stringify({
        version: 1,
        plugins: { search: { enabled: true, settings: {}, source: "import" } }
      })
    );
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [siteId, accountId, `Search site ${stamp.slice(-4)}`, slug, "https://search.example"]
    );
    await client.query(
      `insert into snapshot (id, site_id, kind, storage_prefix, file_count, bytes)
       values ($1, $2, 'import', $3, $4, 100)`,
      [snapId, siteId, prefix, Object.keys(PAGES).length + 1]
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

async function goLive(page: Page, siteId: string) {
  await page.goto(`/a/parks/sites/${siteId}/edit`);
  const publish = page.getByRole("button", { name: "Publish now", exact: true });
  await expect(publish).toBeVisible();
  await publish.click();
  await expect(publish).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });
}

type Batch = { index: string; key: string | undefined; actions: string[] };

/** A stand-in for the Algolia API: a batch endpoint that needs the admin key and a query endpoint that needs the search key. */
async function mockAlgolia() {
  const objects = new Map<string, Record<string, unknown>>();
  const batches: Batch[] = [];
  const queries: Array<{ key: string | undefined; query: string }> = [];
  const body = (request: IncomingMessage) =>
    new Promise<string>((resolve) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
  const server: Server = createServer(async (request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-headers", "*");
    response.setHeader("access-control-allow-private-network", "true");
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const key = request.headers["x-algolia-api-key"] as string | undefined;
    const match = /^\/1\/indexes\/([^/]+)\/(batch|query)$/.exec(url.pathname);
    const payload = JSON.parse((await body(request)) || "{}") as Record<string, unknown>;
    response.setHeader("content-type", "application/json");
    if (match?.[2] === "batch" && key === ADMIN_KEY) {
      const requests = payload.requests as Array<{
        action: string;
        body: Record<string, unknown> & { objectID: string };
      }>;
      batches.push({
        index: decodeURIComponent(match[1] ?? ""),
        key,
        actions: requests.map((item) => `${item.action}:${item.body.objectID}`)
      });
      for (const item of requests) {
        if (item.action === "updateObject") objects.set(item.body.objectID, item.body);
        else objects.delete(item.body.objectID);
      }
      response.end(JSON.stringify({ taskID: batches.length }));
      return;
    }
    if (match?.[2] === "query" && key === SEARCH_KEY) {
      const query = String(payload.query ?? "").toLowerCase();
      queries.push({ key, query });
      const hits = [...objects.values()].filter((record) =>
        JSON.stringify(record).toLowerCase().includes(query)
      );
      response.end(JSON.stringify({ hits }));
      return;
    }
    response.writeHead(403);
    response.end(JSON.stringify({ message: "Invalid Application-ID or API key", status: 403 }));
  });
  await new Promise<void>((resolve) => server.listen(Number(algoliaPort), "127.0.0.1", resolve));
  return {
    objects,
    batches,
    queries,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

test("native search: a box on the live site finds pages from an index built at publish", async ({
  page
}, testInfo) => {
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);
  const { siteId, slug } = await seedSite(stamp);
  const base = `/a/parks/sites/${siteId}/plugins`;
  await signIn(page);

  await page.goto(base);
  const row = page.getByRole("listitem").filter({ hasText: "Search" }).first();
  await expect(row.getByText("On", { exact: true })).toBeVisible();

  await page.goto(`${base}/search`);
  await expect(page.getByRole("heading", { name: "Search", level: 1 })).toBeVisible();
  await expect(page.getByLabel("Provider")).toHaveValue("native");
  await expect(page.getByRole("heading", { name: "Last publish" })).toBeVisible();
  await expect(page.getByText(/Nothing has been sent yet/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Server-side keys" })).toBeVisible();
  await still(page, testInfo, "search-plugin-native-settings");

  await page.getByLabel("Placeholder").fill("Search the club");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await goLive(page, siteId);

  const live = `http://${slug}.localhost:${livePort}`;
  await page.goto(`${live}/`);
  const box = page.getByRole("searchbox", { name: "Search the club" });
  await expect(box).toBeVisible();
  await box.fill("winner");
  const results = page.locator(".fs-search-results");
  await expect(results.getByRole("link", { name: "Open results" })).toHaveAttribute(
    "href",
    "/news/open.html"
  );
  await expect(results.getByRole("link")).toHaveCount(1);
  await still(page, testInfo, "search-plugin-native-live");
  await box.fill("zzzzzz");
  await expect(results).toContainText("No results for");

  const index = await page.request.get(`${live}/_flagstage/search/index.json`);
  expect(index.status()).toBe(200);
  expect(await index.text()).toContain("Greenhouse hours");
});

test("Algolia: settings and the admin key are stored for the site, records follow publishes, and the live box uses the search-only key", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const algolia = await mockAlgolia();
  try {
    const stamp = Date.now().toString(36);
    const { siteId, slug } = await seedSite(`${stamp}a`);
    const base = `/a/parks/sites/${siteId}/plugins/search`;
    await signIn(page);
    await page.goto(base);

    const keys = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Server-side keys" }) });
    await expect(keys.getByText("Not set")).toBeVisible();
    await keys.getByLabel("Enter the key").fill(ADMIN_KEY);
    await keys.getByRole("button", { name: "Save key" }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    await expect(keys.getByText("Set", { exact: true })).toBeVisible();
    await expect(keys.getByLabel("Replace the key")).toHaveValue("");
    expect(await page.content()).not.toContain(ADMIN_KEY);

    await page.getByLabel("Provider").selectOption("algolia");
    await page.getByLabel("Algolia app ID").fill("E2EAPP123");
    await page.getByLabel("Algolia index").fill("club_pages");
    await page.getByLabel("Algolia search key").fill(SEARCH_KEY);
    await page.getByLabel("Algolia endpoint").fill(`http://127.0.0.1:${algoliaPort}`);
    await page.getByLabel("Dry run").check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("Saved to your draft. Go live to publish the change.")
    ).toBeVisible();
    await expect(page.getByLabel("Algolia app ID")).toHaveValue("E2EAPP123");
    await expect(page.getByLabel("Algolia search key")).toHaveValue(SEARCH_KEY);
    expect(await page.content()).not.toContain(ADMIN_KEY);

    await goLive(page, siteId);
    await page.goto(base);
    await expect(page.getByText(/Dry run: 3 to add or update, 0 to remove/)).toBeVisible();
    expect(algolia.batches).toEqual([]);
    await still(page, testInfo, "search-plugin-algolia-dry-run");

    await page.getByLabel("Dry run").uncheck();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("Saved to your draft. Go live to publish the change.")
    ).toBeVisible();
    await goLive(page, siteId);
    await page.goto(base);
    await expect(page.getByText(/Added or updated 3 records and removed 0/)).toBeVisible();
    await expect(page.getByText("Sent", { exact: true })).toBeVisible();
    expect(algolia.batches).toEqual([
      {
        index: "club_pages",
        key: ADMIN_KEY,
        actions: ["updateObject:/", "updateObject:/news/hours.html", "updateObject:/news/open.html"]
      }
    ]);
    expect(await page.content()).not.toContain(ADMIN_KEY);
    await still(page, testInfo, "search-plugin-algolia-published");

    const live = `http://${slug}.localhost:${livePort}`;
    const loader = await page.request.get(`${live}/_flagstage/islands.js`);
    const loaderText = await loader.text();
    expect(loaderText).toContain(SEARCH_KEY);
    expect(loaderText).not.toContain(ADMIN_KEY);

    await page.goto(`${live}/`);
    await page.getByRole("searchbox", { name: "Search" }).fill("greenhouse");
    const results = page.locator(".fs-search-results");
    await expect(results.getByRole("link", { name: "Greenhouse hours" })).toBeVisible();
    await expect(results.getByRole("link")).toHaveCount(1);
    expect(algolia.queries.at(-1)).toEqual({ key: SEARCH_KEY, query: "greenhouse" });
    await still(page, testInfo, "search-plugin-algolia-live");
  } finally {
    await algolia.close();
  }
});
