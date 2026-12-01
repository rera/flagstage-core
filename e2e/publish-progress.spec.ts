import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

const require = createRequire(
  join(dirname(fileURLToPath(import.meta.url)), "../apps/web/package.json")
);
type Db = {
  connect(): Promise<void>;
  end(): Promise<void>;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};
const { Client } = require("pg") as { Client: new (config: { connectionString: string }) => Db };

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://flagstage:flagstage@127.0.0.1:54329/flagstage";
const fixture = `http://127.0.0.1:${process.env.E2E_FIXTURE_PORT ?? "3999"}/`;
/** The namespace of the per-site live sync lock in `packages/publish/src/lock.ts`. */
const LIVE_LOCK = 0x6c697665;

async function connect(): Promise<Db> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  return client;
}

/**
 * Holds the site's live sync lock, so a publish stops at "Copying files to the
 * live site" until the returned function is called. No product code is involved.
 */
async function holdLiveSync(siteId: string): Promise<() => Promise<void>> {
  const client = await connect();
  await client.query("select pg_advisory_lock($1::int, hashtext($2))", [LIVE_LOCK, siteId]);
  return () => client.end();
}

async function publishRuns(siteId: string) {
  const client = await connect();
  try {
    const result = await client.query<{ status: string; kind: string }>(
      "select status, kind from publish_run where site_id = $1 order by created_at",
      [siteId]
    );
    return result.rows;
  } finally {
    await client.end();
  }
}

async function shot(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

/** Imports the fixture and waits on the overview, where the draft is ready to go live. */
async function importedSite(page: Page, name: string): Promise<string> {
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(name);
  await page.getByLabel("Site address").fill(fixture);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  const siteId = page.url().match(/\/sites\/([^/?]+)/)?.[1];
  if (!siteId) throw new Error("The import did not open a site.");
  await expect(page.getByRole("button", { name: "Go live" })).toBeVisible({ timeout: 60_000 });
  return siteId;
}

test("Go live returns at once, shows the running step, and the site turns Live when it is done", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  await signIn(page);
  const siteId = await importedSite(page, `Progress ${stamp}`);
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot(page, testInfo, "publish-progress-0-ready");

  const release = await holdLiveSync(siteId);
  let released = false;
  const finish = async () => {
    if (released) return;
    released = true;
    await release();
  };
  try {
    await page.getByRole("button", { name: "Go live" }).dblclick();

    const progress = page.locator('[data-publish-state="running"]');
    await expect(progress).toBeVisible({ timeout: 15_000 });
    await expect(progress).toContainText("Putting your site live.");
    await expect(progress.locator('[data-step="sync-live"]')).toHaveAttribute(
      "data-state",
      "active"
    );
    await expect(progress.locator('[data-step="build-output"]')).toHaveAttribute(
      "data-state",
      "done"
    );
    await expect(progress.locator('[data-step="host-map"]')).toHaveAttribute("data-state", "wait");
    await expect(page.getByText("Publishing", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Go live" })).toHaveCount(0);
    await shot(page, testInfo, "publish-progress-1-publishing");

    expect(await publishRuns(siteId)).toEqual([{ status: "running", kind: "go-live" }]);
  } finally {
    await finish();
  }

  await expect(page.locator('[data-publish-state="running"]')).toHaveCount(0, {
    timeout: 60_000
  });
  await expect(page.getByText("Live", { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-publish-state="failed"]')).toHaveCount(0);
  await shot(page, testInfo, "publish-progress-2-live");
  expect(await publishRuns(siteId)).toEqual([{ status: "succeeded", kind: "go-live" }]);
});

test("a go-live that failed at the host mapping shows why, and Retry runs only the host mapping", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  await signIn(page);
  const siteId = await importedSite(page, `Retry ${stamp}`);
  await page.setViewportSize({ width: 1280, height: 900 });

  const client = await connect();
  try {
    const snapshot = await client.query<{ id: string }>(
      "select id from snapshot where site_id = $1 and kind = 'import'",
      [siteId]
    );
    // A go-live that stops at the host mapping has already switched the site.
    await client.query("update site set current_snapshot_id = $1, status = 'live' where id = $2", [
      snapshot.rows[0]?.id,
      siteId
    ]);
    await client.query(
      `insert into publish_run (id, site_id, kind, status, step, input, error, finished_at)
       values ($1, $2, 'go-live', 'failed', 'host-map', $3::jsonb, $4, now())`,
      [
        randomUUID(),
        siteId,
        JSON.stringify({ snapshotId: snapshot.rows[0]?.id }),
        "The site's files were published, but its address could not be updated at the edge, so the publish did not finish. Try again."
      ]
    );
  } finally {
    await client.end();
  }

  await page.reload();
  const failed = page.locator('[data-publish-state="failed"]');
  await expect(failed).toBeVisible();
  await expect(failed).toContainText("The publish did not finish.");
  await expect(failed).toContainText("could not be updated at the edge");
  await expect(page.getByRole("button", { name: "Go live" })).toHaveCount(0);
  await shot(page, testInfo, "publish-progress-3-failed");

  await failed.getByRole("button", { name: "Retry" }).click();

  await expect(page.locator('[data-publish-state="failed"]')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText("Live", { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  expect(await publishRuns(siteId)).toEqual([
    { status: "failed", kind: "go-live" },
    { status: "succeeded", kind: "host-map" }
  ]);
});
