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

const STORIES = [
  { slug: "putting-basics", title: "Putting basics", date: "2026-01-10", section: "Instruction" },
  { slug: "chipping-drills", title: "Chipping drills", date: "2026-02-10", section: "Instruction" },
  { slug: "tour-recap", title: "Tour recap", date: "2026-03-10", section: "News" },
  { slug: "club-fitting", title: "Club fitting", date: "2026-04-10", section: "Equipment" }
];

const story = (index: number) => {
  const item = STORIES[index];
  const others = STORIES.filter((_, n) => n !== index);
  const ld = JSON.stringify({
    "@type": "NewsArticle",
    headline: item?.title,
    datePublished: item?.date,
    articleSection: item?.section,
    author: { "@type": "Person", name: "Ada Park" }
  });
  return `<!doctype html><html><head><title>${item?.title}</title><script type="application/ld+json">${ld}</script></head><body>
<h1>${item?.title}</h1>
<ul class="more"><!--#collection source="related" limit="2" refs="/stories/${others[0]?.slug}/" --><li class="more-item"><a href="{{url}}">{{title}}</a></li>
<!--#collection /--></ul>
</body></html>`;
};

const HUB = `<!doctype html><html><head><title>Hub</title></head><body>
<h1>Hub</h1>
<section id="curated"><!--#collection source="curated" list="hub" -->{{#if slot.lead}}<h2 class="lead"><a href="{{url}}">{{title}}</a></h2>{{else}}<p class="top"><a href="{{url}}">{{title}}</a></p>{{/if}}
<!--#collection /--></section>
<section id="related"><!--#collection source="related" refs="/stories/club-fitting/" -->
<p class="picked"><a href="{{url}}">{{title}}</a></p>
<!--#collection /--></section>
<section id="listing"><!--#collection name="latest" -->
<li class="latest">{{position}}. <a href="{{url}}">{{title}}</a> {{date}}{{#if author}} by {{author}}{{/if}}</li>
<!--#collection /--></section>
</body></html>`;

const lists = (lead: string, top: string[]) => [{ id: "hub", title: "Hub", lead, top }];

async function signIn(page: Page) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill("e2e@example.com");
  await form.getByLabel("Password").fill("e2e-password-e2e-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/accounts/);
}

async function revealNav(page: Page) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
}

function writeSource(prefix: string) {
  const src = join(storageDir, prefix, "src");
  const files: Record<string, string> = {
    "index.html":
      "<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1></body></html>",
    "hub/index.html": HUB,
    ".flagstage/collections.json": JSON.stringify({
      version: 1,
      collections: { latest: { where: "type=article", limit: 3 } }
    }),
    ".flagstage/plugins.json": JSON.stringify({
      version: 1,
      plugins: {
        related: { enabled: true, settings: { limit: 2 }, source: "manual" },
        curated: {
          enabled: true,
          settings: { lists: lists("/stories/tour-recap/", ["/stories/putting-basics/"]) },
          source: "manual"
        }
      }
    }),
    ".flagstage/baseline.json": JSON.stringify({ version: 1, pages: [], covered: [] }),
    ".flagstage/drift.json": JSON.stringify({ version: 1, includes: [] })
  };
  STORIES.forEach((item, index) => {
    files[`stories/${item.slug}/index.html`] = story(index);
  });
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    writeFileSync(join(src, path), body);
  }
  return Object.keys(files).length;
}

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
    const runId = randomUUID();
    const slug = `hub-${stamp.slice(-4)}`;
    const prefix = `snapshots/${siteId}/${snapId}/`;
    const count = writeSource(prefix);
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone)
       values ($1, $2, $3, $4, $5, 'preview', 'America/New_York')`,
      [siteId, accountId, `Hub site ${stamp.slice(-4)}`, slug, "https://hub.example"]
    );
    await client.query(
      `insert into snapshot (id, site_id, kind, storage_prefix, file_count, bytes)
       values ($1, $2, 'import', $3, $4, 4000)`,
      [snapId, siteId, prefix, count]
    );
    await client.query(
      `insert into import_run (id, site_id, source_url, status, stats, fidelity_report)
       values ($1, $2, $3, 'preview', $4::jsonb, $5::jsonb)`,
      [
        runId,
        siteId,
        "https://hub.example",
        JSON.stringify({ pages: count, assets: 0 }),
        JSON.stringify({
          forms: [],
          plugins: [],
          missingAssets: [],
          cssBackgrounds: [],
          uncertain: []
        })
      ]
    );
    return { siteId, slug };
  } finally {
    await client.end();
  }
}

test("a hub page shows curated, related, and listing blocks, and a pinned lead changes it", async ({
  page
}, testInfo) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const { siteId, slug } = await seedSite(stamp);
  const live = `http://${slug}.localhost:${livePort}`;
  const base = `/a/parks/sites/${siteId}`;
  await signIn(page);

  await page.goto(base);
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("button", { name: "Go live" })).toHaveCount(0, { timeout: 60_000 });

  await expect(async () => {
    const hub = await page.request.get(`${live}/hub/`);
    expect(hub.status()).toBe(200);
  }).toPass({ timeout: 30_000 });

  await page.goto(`${live}/hub/`);
  await expect(page.locator("#curated .lead")).toHaveText("Tour recap");
  await expect(page.locator("#curated .top")).toHaveText(["Putting basics"]);
  await expect(page.locator("#related .picked")).toHaveText(["Club fitting"]);
  await expect(page.locator("#listing .latest")).toHaveText([
    "1. Club fitting 2026-04-10 by Ada Park",
    "2. Tour recap 2026-03-10 by Ada Park",
    "3. Chipping drills 2026-02-10 by Ada Park"
  ]);
  const html = await page.content();
  expect(html).not.toContain("<!--#collection");
  if (testInfo.project.name === "chromium") {
    mkdirSync("/opt/cursor/artifacts", { recursive: true });
    await page.screenshot({ path: "/opt/cursor/artifacts/hub-page-blocks.png", fullPage: true });
  }

  await page.goto(`${live}/stories/putting-basics/`);
  await expect(page.locator(".more .more-item")).toHaveText(["Chipping drills"]);

  await page.goto(`${base}/plugins`);
  for (const label of ["Related content", "Curated collections", "Taxonomy archives"]) {
    await expect(page.getByRole("listitem").filter({ hasText: label })).toBeVisible();
  }
  const archives = page.getByRole("listitem").filter({ hasText: "Taxonomy archives" });
  await expect(archives.getByText("Off", { exact: true })).toBeVisible();

  await page.goto(`${base}/plugins/curated`);
  await expect(page.getByRole("heading", { name: "Curated collections", level: 2 })).toBeVisible();
  const field = page.getByLabel("Lists");
  await expect(field).toHaveValue(/"lead": "\/stories\/tour-recap\/"/);
  await field.fill(
    JSON.stringify(lists("/stories/club-fitting/", ["/stories/chipping-drills/", "/stories/gone/"]))
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();

  await page.goto(base);
  await revealNav(page);
  await page.getByRole("link", { name: "Make changes", exact: true }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Go live" })).toBeVisible();
  }).toPass({ timeout: 90_000 });
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });

  await expect(async () => {
    await page.goto(`${live}/hub/`);
    await expect(page.locator("#curated .lead")).toHaveText("Club fitting", { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.locator("#curated .top")).toHaveText(["Chipping drills"]);
  await expect(page.locator("#listing .latest")).toHaveCount(3);
});
