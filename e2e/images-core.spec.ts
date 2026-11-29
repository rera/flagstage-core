import { request as httpRequest } from "node:http";
import { mkdirSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

const source = `http://127.0.0.1:${process.env.E2E_IMAGES_PORT ?? "4005"}/`;
const livePort = Number(process.env.DEV_SITES_PORT ?? 8088);

type Live = { status: number; headers: Record<string, string>; body: Buffer };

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
            body: Buffer.concat(chunks)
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

async function revealNav(page: Page) {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
}

async function still(page: Page, testInfo: { project: { name: string } }, name: string) {
  if (testInfo.project.name !== "chromium") return;
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png`, fullPage: true });
}

test("an imported site with plain images goes live with sized, modern, lazy images", async ({
  page
}, testInfo) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const siteName = `Images ${stamp}`;
  const host = `images-${stamp}.localhost`;

  await signIn(page);
  await page.goto("/a/parks/sites");
  await page.getByRole("button", { name: "New site" }).click();
  await page.getByLabel("Site name").fill(siteName);
  await page.getByLabel("Site address").fill(source);
  await page.getByRole("button", { name: "Import a site" }).click();
  await expect(page).toHaveURL(/\/sites\/[^/]+$/);
  await expect(page.getByRole("heading", { name: siteName })).toBeVisible();

  await revealNav(page);
  await page.getByRole("link", { name: "Make changes", exact: true }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Go live" })).toBeVisible();
  }).toPass({ timeout: 90_000 });
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByRole("status")).toHaveText("This snapshot is live.", { timeout: 60_000 });

  let home = "";
  await expect(async () => {
    const live = await fetchLive(host, "/");
    expect(live.status).toBe(200);
    home = live.body.toString("utf8");
  }).toPass({ timeout: 30_000 });

  const tags = home.match(/<img\b[^>]*>/g) ?? [];
  expect(tags).toHaveLength(3);
  const [dawn, dock, asShot] = tags;
  expect(dawn).toContain('alt="The harbor at dawn"');
  expect(dawn).toContain('width="1600" height="900"');
  expect(dawn).toMatch(/srcset="[^"]*480w[^"]*960w[^"]*1440w[^"]*1600w"/);
  expect(dawn).toContain('sizes="(min-width: 960px) 960px, 100vw"');
  expect(dawn).not.toContain("loading=");
  expect(dock).toContain('width="1000" height="600"');
  expect(dock).toContain('loading="lazy"');
  expect(dock).toContain('decoding="async"');
  expect(asShot).toContain('data-flagstage-image="off"');
  expect(asShot).not.toContain("srcset");
  expect(asShot).not.toContain("width=");
  expect(home).toMatch(/<picture><source type="image\/avif" srcset="[^"]*\.avif 480w/);
  expect(home).toMatch(/<source type="image\/webp" srcset="[^"]*\.webp 480w/);
  expect(home).toContain("<footer>Harbor footer</footer>");

  const gallery = (await fetchLive(host, "/gallery")).body.toString("utf8");
  expect(gallery).toContain(
    'srcset="/img/buoy-480.jpg 480w, /img/buoy-960.jpg 960w" sizes="100vw"'
  );
  expect(gallery).toMatch(
    /<picture><source type="image\/avif" srcset="[^"]*480w, [^"]*960w" sizes="100vw">/
  );

  const avif = home.match(/\/assets\/img\/[0-9a-f]{16}-480-q75\.avif/)?.[0] ?? "";
  expect(avif).not.toBe("");
  const file = await fetchLive(host, avif);
  expect(file.status).toBe(200);
  expect(file.headers["content-type"]).toBe("image/avif");
  expect(file.body.subarray(4, 12).toString("latin1")).toBe("ftypavif");
  const original = await fetchLive(host, "/img/harbor-wide.jpg");
  expect(original.status).toBe(200);
  expect(file.body.byteLength).toBeLessThan(original.body.byteLength);

  await page.goto(`http://${host}:${livePort}/`);
  const shown = await page.evaluate(() =>
    [...document.images].map((image) => ({
      alt: image.alt,
      source: image.currentSrc,
      loaded: image.complete && image.naturalWidth > 0
    }))
  );
  expect(shown).toHaveLength(3);
  expect(shown[0]).toMatchObject({ alt: "The harbor at dawn", loaded: true });
  expect(shown[0]?.source).toMatch(/\/assets\/img\/[0-9a-f]{16}-\d+-q75\.avif$/);
  expect(shown[2]?.source).toMatch(/\/img\/dock\.jpg$/);
  await still(page, testInfo, "images-core-live");
});
