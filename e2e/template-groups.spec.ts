import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Browser } from "@playwright/test";

/**
 * Visual comparison of imported pages with the pages they were derived from.
 *
 * `template-groups-data.ts` imports the template group fixtures. For each group's sampled pages
 * this renders the public page the importer sampled and the page the import produced, at the
 * same width, and counts the pixels that differ. The ratio is attached to each test, and the
 * two screenshots and a diff with it, so a change to derivation shows up as a number.
 *
 * It does not use the app, so it needs nothing but a browser.
 */

type Data = {
  groups: Array<{
    id: string;
    title: string;
    pages: Array<{ path: string; source: string; imported: string }>;
  }>;
};

// A 1x1 grey PNG. Every image on both pages is this one file, so a difference is layout, not a picture.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

/** The most pixels allowed to differ, by group. Measured on the fixtures, then rounded up. */
const ALLOWED: Record<string, number> = {
  articles: 0.03,
  sections: 0.01,
  events: 0.01,
  "long-form": 0.06
};

let data: Data;

test.beforeAll(() => {
  const file = join(mkdtempSync(join(tmpdir(), "template-groups-")), "data.json");
  execFileSync(process.execPath, ["--import", "tsx", "e2e/template-groups-data.ts", file], {
    cwd: join(import.meta.dirname, ".."),
    stdio: "inherit"
  });
  data = JSON.parse(readFileSync(file, "utf8")) as Data;
});

async function shoot(browser: Browser, origin: string, html: string): Promise<Buffer> {
  const context = await browser.newContext({
    viewport: { width: 1100, height: 900 },
    timezoneId: "America/New_York"
  });
  const page = await context.newPage();
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && route.request().resourceType() === "document") {
      await route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    } else if (/\.(png|jpe?g|webp|gif)$/i.test(url.pathname) || url.pathname.includes("/assets/")) {
      await route.fulfill({ contentType: "image/png", body: PIXEL });
    } else {
      await route.abort();
    }
  });
  // Third-party widgets and lists a plugin builds are not part of the template. Neither side shows them.
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent =
        "iframe, [data-flagstage-area], .latest > ul { display: none !important }";
      document.head.append(style);
    });
  });
  await page.goto(`${origin}/page`);
  await page.evaluate(() => document.fonts.ready);
  const shot = await page.screenshot({ fullPage: true });
  await context.close();
  return shot;
}

async function compare(
  browser: Browser,
  left: Buffer,
  right: Buffer
): Promise<{ ratio: number; diff: Buffer }> {
  const page = await browser.newPage();
  const result = await page.evaluate(
    async ([a, b]) => {
      const load = (data: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = reject;
          image.src = `data:image/png;base64,${data}`;
        });
      const [one, two] = await Promise.all([load(a as string), load(b as string)]);
      const width = Math.max(one.width, two.width);
      const height = Math.max(one.height, two.height);
      const read = (image: HTMLImageElement) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("No canvas");
        context.fillStyle = "#ff00ff";
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, width, height).data;
      };
      const first = read(one);
      const second = read(two);
      const out = document.createElement("canvas");
      out.width = width;
      out.height = height;
      const outContext = out.getContext("2d");
      if (!outContext) throw new Error("No canvas");
      const diff = outContext.createImageData(width, height);
      let different = 0;
      for (let at = 0; at < first.length; at += 4) {
        const same =
          Math.abs((first[at] ?? 0) - (second[at] ?? 0)) < 16 &&
          Math.abs((first[at + 1] ?? 0) - (second[at + 1] ?? 0)) < 16 &&
          Math.abs((first[at + 2] ?? 0) - (second[at + 2] ?? 0)) < 16;
        if (!same) different += 1;
        diff.data[at] = same ? 235 : 220;
        diff.data[at + 1] = same ? 235 : 20;
        diff.data[at + 2] = same ? 235 : 60;
        diff.data[at + 3] = 255;
      }
      outContext.putImageData(diff, 0, 0);
      return {
        ratio: different / (width * height),
        diff: out.toDataURL("image/png").split(",")[1]
      };
    },
    [left.toString("base64"), right.toString("base64")]
  );
  await page.close();
  return { ratio: result.ratio, diff: Buffer.from(result.diff ?? "", "base64") };
}

const GROUPS = ["articles", "sections", "events", "long-form"];

for (const id of GROUPS) {
  test.describe(`template group: ${id}`, () => {
    test.skip(({ isMobile }) => isMobile, "The comparison is made at one desktop width.");

    for (const index of [0, 1]) {
      test(`sampled page ${index + 1} matches its source`, async ({ browser }, testInfo) => {
        const group = data.groups.find((item) => item.id === id);
        const sample = group?.pages[index];
        if (!group || !sample) throw new Error(`No sample ${index} for ${id}`);
        const source = await shoot(browser, "https://sampled.test", sample.source);
        const imported = await shoot(browser, "https://imported.test", sample.imported);
        const { ratio, diff } = await compare(browser, source, imported);
        const label = `${group.id}-${index + 1}`;
        if (process.env.SHOTS_DIR) {
          writeFileSync(join(process.env.SHOTS_DIR, `${label}-source.png`), source);
          writeFileSync(join(process.env.SHOTS_DIR, `${label}-imported.png`), imported);
          writeFileSync(join(process.env.SHOTS_DIR, `${label}-diff.png`), diff);
        }
        await testInfo.attach(`${label}-source.png`, { body: source, contentType: "image/png" });
        await testInfo.attach(`${label}-imported.png`, {
          body: imported,
          contentType: "image/png"
        });
        await testInfo.attach(`${label}-diff.png`, { body: diff, contentType: "image/png" });
        testInfo.annotations.push({
          type: "visual-diff",
          description: `${group.title}, ${sample.path}: ${(ratio * 100).toFixed(2)}% of pixels differ`
        });
        console.log(`visual-diff ${group.id} ${sample.path} ${(ratio * 100).toFixed(2)}%`);
        expect(ratio).toBeLessThanOrEqual(ALLOWED[group.id] ?? 0.02);
      });
    }
  });
}
