import { execFileSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdirSync } from "node:fs";

import { formHydrated } from "./hydrated";
import { expect, test, type Page } from "./test";

const stories = `http://127.0.0.1:${process.env.E2E_STORIES_PORT ?? "4004"}/`;
const livePort = Number(process.env.DEV_SITES_PORT ?? 8088);
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://flagstage:flagstage@127.0.0.1:54329/flagstage";
const storageDir = process.env.FS_STORAGE_DIR ?? "/tmp/flagstage-e2e-storage";

type Live = { status: number; headers: Record<string, string>; body: string };

function fetchLive(host: string, path: string): Promise<Live> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: livePort, path, headers: { host } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) {
            headers[name] = Array.isArray(value) ? value.join(", ") : (value ?? "");
          }
          resolve({
            status: response.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

async function publishEdit(page: Page, siteBase: string) {
  const publish = page.getByRole("button", { name: "Publish now", exact: true });
  await expect(async () => {
    await page.goto(`${siteBase}/edit`);
    await expect(publish).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await publish.click();
  await expect(publish).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });
}

async function still(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

test("SEO files, a wildcard redirect, 404 and 410 pages, noindex, and a moved page's 301", async ({
  page
}, testInfo) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const siteName = `Seo ${stamp}`;
  const slug = `seo-${stamp}`;
  const host = `${slug}.localhost`;

  await signIn(page);
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(siteName);
  await page.getByLabel("Site address").fill(stories);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  await expect(page.getByRole("heading", { name: siteName })).toBeVisible();
  const siteId = page.url().match(/\/sites\/([^/?#]+)/)?.[1] ?? "";
  expect(siteId).toBeTruthy();
  const siteBase = `/a/parks/sites/${siteId}`;

  await page.getByRole("link", { name: "Make changes", exact: true }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Go live" })).toBeVisible();
  }).toPass({ timeout: 90_000 });
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });

  await expect(async () => {
    await page.goto(`${siteBase}/plugins`);
    await expect(page.getByRole("heading", { name: "Plugins", level: 1 })).toBeVisible({
      timeout: 5000
    });
  }).toPass({ timeout: 30_000 });
  const seoRow = page.getByRole("listitem").filter({ hasText: "SEO" });
  await expect(seoRow.getByText("On", { exact: true })).toBeVisible();
  await expect(seoRow.getByText(/Set up during import/)).toBeVisible();

  await page.goto(`${siteBase}/plugins/seo`);
  await expect(page.getByLabel("Origin")).toHaveValue("http://127.0.0.1:4004");
  await formHydrated(page.getByRole("button", { name: "Save", exact: true }));
  await page.getByLabel("Origin").fill("https://www.example.com");
  await page.getByLabel("Production hosts").fill("www.example.com");
  await page.getByLabel("Site name").fill("Example Stories");
  await page.getByLabel("Group by").selectOption("path");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await still(page, testInfo, "seo-settings");

  await page.goto(`${siteBase}/plugins`);
  await expect(page.getByRole("listitem").filter({ hasText: "Redirects" })).toHaveCount(0);
  await page.goto(`${siteBase}/settings/domain?tab=redirects`);
  await expect(page.getByText("No redirects yet.")).toBeVisible();
  const bulk = Array.from({ length: 300 }, (_, i) => `/legacy-${i} /current-${i}`);
  await page.getByText("Paste a redirect map").click();
  await page
    .getByLabel("Redirect map")
    .fill(
      [
        "/old-stories/* /story/$1",
        "/about-us /watch",
        "/retired 410",
        "# imported map",
        ...bulk
      ].join("\n")
    );
  await page.getByRole("button", { name: "Add redirects" }).click();
  await expect(page.getByText("Saved to your draft. Apply changes to put it live.")).toBeVisible();
  await page.getByText("Paste a redirect map").click();
  await page.getByLabel("Redirect map").fill("/another/* /story/$1\nnot a rule");
  await page.getByRole("button", { name: "Add redirects" }).click();
  await expect(page.getByText(/Line 2/)).toBeVisible();
  await page.goto(`${siteBase}/settings/domain?tab=redirects`);
  await expect(page.getByRole("row").filter({ hasText: "/retired" })).toContainText("Gone");
  await expect(page.getByRole("row").filter({ hasText: "/another/*" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Apply changes" })).toContainText(
    "303 changes are waiting."
  );
  await still(page, testInfo, "redirects-settings");

  await publishEdit(page, siteBase);

  await expect(async () => {
    expect((await fetchLive(host, "/")).status).toBe(200);
  }).toPass({ timeout: 30_000 });

  const home = await fetchLive(host, "/");
  expect(home.body).toContain('<link rel="canonical" href="https://www.example.com/">');
  expect(home.headers["x-robots-tag"]).toBe("noindex, nofollow");

  const robots = await fetchLive(host, "/robots.txt");
  expect(robots.status).toBe(200);
  expect(robots.body).toContain("Sitemap: https://www.example.com/sitemap.xml");
  const index = await fetchLive(host, "/sitemap.xml");
  expect(index.status).toBe(200);
  expect(index.body).toContain("<sitemapindex");
  expect(index.body).toContain("https://www.example.com/sitemap-story.xml");
  const collection = await fetchLive(host, "/sitemap-story.xml");
  expect(collection.body).toContain("<loc>https://www.example.com/story/01/</loc>");
  expect(collection.body).not.toContain("404.html");
  const article = await fetchLive(host, "/story/01");
  const ld = [
    ...article.body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)
  ]
    .map((match) => JSON.parse(match[1] ?? "{}") as { "@type"?: string })
    .map((block) => block["@type"]);
  expect(ld).toContain("NewsArticle");
  expect(ld).toContain("BreadcrumbList");

  const wildcard = await fetchLive(host, "/old-stories/12?utm=a");
  expect(wildcard.status).toBe(301);
  expect(wildcard.headers.location).toBe("/story/12?utm=a");
  const exact = await fetchLive(host, "/about-us");
  expect(exact.status).toBe(301);
  expect(exact.headers.location).toBe("/watch");
  const imported = await fetchLive(host, "/legacy-299");
  expect(imported.status).toBe(301);
  expect(imported.headers.location).toBe("/current-299");

  const gone = await fetchLive(host, "/retired");
  expect(gone.status).toBe(410);
  expect(gone.body).toContain("This page is gone");
  const missing = await fetchLive(host, "/no-such-page");
  expect(missing.status).toBe(404);
  expect(missing.body).toContain("Page not found");

  await page.goto(`${siteBase}/plugins/seo`);
  await formHydrated(page.getByRole("button", { name: "Save", exact: true }));
  await page.getByLabel("Production hosts").fill(`www.example.com\n${host}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await publishEdit(page, siteBase);
  await expect(async () => {
    const live = await fetchLive(host, "/");
    expect(live.status).toBe(200);
    expect(live.headers["x-robots-tag"]).toBeUndefined();
  }).toPass({ timeout: 30_000 });

  const moved = execFileSync(
    "pnpm",
    [
      "--filter",
      "@flagstage/agent",
      "exec",
      "tsx",
      "scripts/e2e-move-page.ts",
      siteId,
      "story/05/index.html",
      "story/five/index.html"
    ],
    {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: databaseUrl, FS_STORAGE_DIR: storageDir }
    }
  );
  expect(moved).toContain("Preview updated");

  await publishEdit(page, siteBase);

  await expect(async () => {
    const old = await fetchLive(host, "/story/05");
    expect(old.status).toBe(301);
    expect(old.headers.location).toBe("/story/five/");
  }).toPass({ timeout: 30_000 });
  const fresh = await fetchLive(host, "/story/five/");
  expect(fresh.status).toBe(200);
  const after = await fetchLive(host, "/sitemap-story.xml");
  expect(after.body).toContain("/story/five/");
  expect(after.body).not.toContain("/story/05/");
  await still(page, testInfo, "seo-redirects-live");
});
