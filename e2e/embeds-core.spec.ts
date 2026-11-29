import { request as httpRequest } from "node:http";
import { mkdirSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

const source = `http://127.0.0.1:${process.env.E2E_EMBEDS_PORT ?? "4006"}/`;
const livePort = Number(process.env.DEV_SITES_PORT ?? 8088);

type GrantConsent = { flagstage: { consent: { grant(category: string): void } } };

function fetchLive(host: string, path: string): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: livePort, path, headers: { host } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) })
        );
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

test("an imported site's video iframes go live as click-to-load facades resolved through oEmbed", async ({
  page
}, testInfo) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const siteName = `Talks ${stamp}`;
  const host = `talks-${stamp}.localhost`;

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

  expect(home.match(/data-embed="facade"/g)).toHaveLength(3);
  expect(home).toContain('data-provider="youtube"');
  expect(home).toContain(
    'data-src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?feature=oembed"'
  );
  expect(home).toContain(
    'data-src="https://player.vimeo.com/video/123456789?h=abcdef1234&amp;dnt=1"'
  );
  expect(home).toContain('data-src="https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC"');
  expect(home).toContain("Harbor reel");
  expect(home).toContain("Quiet Trail");
  expect(home.match(/src="\/assets\/embed\/[0-9a-f]{16}\.jpg"/g)).toHaveLength(3);
  expect(home).toContain('data-embed="link"');
  expect(home).toContain(
    '<a class="fs-embed-link" href="https://www.youtube.com/watch?v=aaaaaaaaaaa">Old clip</a>'
  );
  expect(home.match(/<iframe/g)).toHaveLength(1);
  expect(home).toContain("https://maps.example.com/embed/harbor");
  expect(home).not.toContain("<!--#embed");

  const thumbnail = home.match(/\/assets\/embed\/[0-9a-f]{16}\.jpg/)?.[0] ?? "";
  const file = await fetchLive(host, thumbnail);
  expect(file.status).toBe(200);
  expect(file.body.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await page.route(/youtube|vimeo|spotify|maps\.example\.com/, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<p>player</p>" })
  );
  await page.goto(`http://${host}:${livePort}/`);
  await page.waitForLoadState("networkidle");
  const outside = (url: string) => /youtube|ytimg|vimeo|spotify|127\.0\.0\.1:4006|oembed/.test(url);
  expect(requested.filter(outside)).toEqual([]);

  const thumbs = await page.evaluate(() =>
    [...document.querySelectorAll("img.fs-embed-thumb")].map((image) => ({
      loaded: (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
      source: (image as HTMLImageElement).currentSrc
    }))
  );
  expect(thumbs).toHaveLength(3);
  expect(thumbs.every((item) => item.loaded && item.source.includes(`${host}:${livePort}`))).toBe(
    true
  );
  await expect(
    page.locator('iframe[src*="youtube"], iframe[src*="vimeo"], iframe[src*="spotify"]')
  ).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Venue tour/ })).toHaveAttribute(
    "href",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );
  await expect(page.getByRole("button", { name: /Play/ })).toHaveCount(0);
  await still(page, testInfo, "embeds-core-before-consent");

  await page.evaluate(() =>
    (window as unknown as GrantConsent).flagstage.consent.grant("functional")
  );
  const play = page.getByRole("button", { name: "Play: Venue tour" });
  await expect(play).toBeVisible();
  await expect(page.getByRole("button", { name: /Play/ })).toHaveCount(3);
  expect(
    await page
      .locator('.fs-embed[data-embed="facade"] a.fs-embed-link')
      .evaluateAll((links) => links.every((link) => (link as HTMLElement).offsetParent === null))
  ).toBe(true);
  await still(page, testInfo, "embeds-core-facades");
  await play.click();
  await expect(page.locator("iframe.fs-embed-frame").first()).toHaveAttribute(
    "src",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?feature=oembed&autoplay=1"
  );
  await page.getByRole("button", { name: "Play: Harbor reel" }).click();
  await expect(page.locator('iframe.fs-embed-frame[src*="vimeo"]')).toHaveAttribute(
    "src",
    "https://player.vimeo.com/video/123456789?h=abcdef1234&dnt=1&autoplay=1"
  );
  expect(requested.some((url) => url.includes("youtube-nocookie.com"))).toBe(true);
  await still(page, testInfo, "embeds-core-playing");
});
