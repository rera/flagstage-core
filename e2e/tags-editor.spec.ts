import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "./test";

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

async function seedSite(stamp: string, plugins: object) {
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
      "<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1></body></html>"
    );
    writeFileSync(join(src, ".flagstage", "plugins.json"), JSON.stringify(plugins));
    await client.query(
      `insert into site (id, account_id, name, slug, source_url, status, time_zone, current_snapshot_id, draft_snapshot_id)
       values ($1, $2, $3, $4, $5, 'live', 'America/New_York', null, null)`,
      [
        siteId,
        accountId,
        `Tags site ${stamp.slice(-4)}`,
        `tags-${stamp.slice(-4)}`,
        "https://tags.example"
      ]
    );
    await client.query(
      `insert into snapshot (id, site_id, kind, storage_prefix, file_count, bytes)
       values ($1, $2, 'import', $3, 2, 200)`,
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
  const size = page.viewportSize();
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.setViewportSize({ width: 1100, height: 3200 });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png` });
  if (size) await page.setViewportSize(size);
}

/** A click before React hydrates the editor does nothing, so wait until the button carries React's props. */
async function hydrated(control: Locator) {
  await expect
    .poll(() =>
      control.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps$")))
    )
    .toBe(true);
}

const IMPORTED = {
  version: 1,
  plugins: {
    tags: {
      enabled: true,
      source: "import",
      settings: {
        gtmContainerId: "GTM-E2E1234",
        customTags: [
          {
            id: "widget-vendor-example-1a2b3c",
            name: "widget.vendor.example",
            src: "https://widget.vendor.example/w.js",
            attrs: { "data-site": "abc" },
            enabled: false,
            order: 0
          }
        ]
      }
    }
  }
};

const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true }).click();

test("custom tags are edited in a form that checks each field, and a tag found on import starts off", async ({
  page
}, testInfo) => {
  const { siteId } = await seedSite(Date.now().toString(36), IMPORTED);
  const url = `/a/parks/sites/${siteId}/plugins/tags`;
  await signIn(page);
  await page.goto(url);

  const found = page.getByRole("group", { name: /^Tag 1/ });
  await expect(found.getByText("Off", { exact: true })).toBeVisible();
  await expect(found.getByLabel("Script address")).toHaveValue(
    "https://widget.vendor.example/w.js"
  );
  await expect(found.getByLabel("Turn this tag on")).not.toBeChecked();
  await expect(found.getByText("Script attributes kept from the import: data-site.")).toBeVisible();

  const add = page.getByRole("button", { name: "Add a custom tag" });
  await hydrated(add);
  await add.click();
  const chat = page.getByRole("group", { name: /^Tag 2/ });
  await chat.getByLabel("Name", { exact: true }).fill("Live chat");
  await expect(chat.getByLabel("Tag ID")).toHaveValue("live-chat");
  await chat.getByLabel("What it loads").selectOption("inline");
  const code = chat.getByLabel("Inline code");
  await code.fill('var seats = 3; // widget\nwindow.chat = "ready";');
  const colored = chat.locator("pre[aria-hidden]");
  await expect(colored.locator("span.italic", { hasText: "// widget" })).toBeVisible();
  await expect(colored.locator("span", { hasText: '"ready"' }).first()).toHaveClass(/emerald/);
  await expect(colored.locator("span", { hasText: "var" }).first()).toHaveClass(/violet/);
  await chat.getByLabel("Consent category").selectOption("functional");
  await chat.getByLabel("Placement").selectOption("body-open");
  await chat.getByLabel("Order").fill("-1");
  await chat.getByText("Where it runs").click();
  await chat.getByLabel("Paths").first().fill("/contact\n/support/*");
  await chat.getByRole("group", { name: "Never run on" }).getByLabel("Sections").fill("legal");
  await still(page, testInfo, "tags-editor");
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (item) => item.impact === "serious" || item.impact === "critical"
  );
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);

  await chat.getByLabel("Tag ID").fill("Live Chat");
  await expect(
    chat.getByText("Use lowercase letters, digits, and dashes, starting with a letter.")
  ).toBeVisible();
  await chat.getByLabel("Paths").first().fill("contact");
  await expect(chat.getByText(/Start with \/ and use no spaces/)).toBeVisible();
  await found.getByLabel("Script address").fill("http://widget.vendor.example/w.js");
  await expect(
    found.getByText("Give the full script address, starting with https://.")
  ).toBeVisible();
  await still(page, testInfo, "tags-editor-errors");

  await save(page);
  await expect(
    page.getByRole("alert").filter({ hasText: "Fix the highlighted fields" })
  ).toBeVisible();
  await expect(page.getByText("Saved to your draft.")).toHaveCount(0);
  await expect(page).toHaveURL(url);

  await chat.getByLabel("Tag ID").fill("live-chat");
  await chat.getByLabel("Paths").first().fill("/contact\n/support/*");
  await found.getByLabel("Script address").fill("https://widget.vendor.example/w.js");
  await found.getByLabel("Turn this tag on").check();
  await page.getByLabel("Consent platform").fill("onetrust");
  await page.getByLabel("Google consent mode").check();
  await page.getByLabel("Live hosts").fill("www.example.com");
  await save(page);
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();

  await page.goto(url);
  const reloadedFound = page.getByRole("group", { name: /^Tag 1/ });
  await expect(reloadedFound.getByText("Off", { exact: true })).toHaveCount(0);
  await expect(reloadedFound.getByLabel("Turn this tag on")).toBeChecked();
  await expect(
    reloadedFound.getByText("Script attributes kept from the import: data-site.")
  ).toBeVisible();
  const reloaded = page.getByRole("group", { name: /^Tag 2: Live chat/ });
  await expect(reloaded.getByLabel("What it loads")).toHaveValue("inline");
  await expect(reloaded.getByLabel("Inline code")).toHaveValue(
    'var seats = 3; // widget\nwindow.chat = "ready";'
  );
  await expect(reloaded.getByLabel("Consent category")).toHaveValue("functional");
  await expect(reloaded.getByLabel("Placement")).toHaveValue("body-open");
  await expect(reloaded.getByLabel("Order")).toHaveValue("-1");
  await reloaded.getByText("Where it runs").click();
  await expect(reloaded.getByLabel("Paths").first()).toHaveValue("/contact\n/support/*");
  await expect(
    reloaded.getByRole("group", { name: "Never run on" }).getByLabel("Sections")
  ).toHaveValue("legal");
  await expect(page.getByLabel("Consent platform")).toHaveValue("onetrust");
  await expect(page.getByLabel("Google consent mode")).toBeChecked();
  await expect(page.getByLabel("Live hosts")).toHaveValue("www.example.com");

  await reloaded.getByRole("button", { name: "Remove tag" }).click();
  await expect(page.getByRole("group", { name: /^Tag 2/ })).toHaveCount(0);
  await save(page);
  await expect(page.getByText("Saved to your draft. Go live to publish the change.")).toBeVisible();
  await expect(page.getByRole("group", { name: /^Tag 2/ })).toHaveCount(0);
  await expect(page.getByRole("group", { name: /^Tag 1/ })).toBeVisible();
});
