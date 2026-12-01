import { describe, expect, it, vi } from "vitest";

import type { CrawlOptions } from "../crawl";
import { FIXTURE_CONTENT_TYPES, FIXTURE_SITE, FIXTURE_SPACE } from "./fixtures";
import { harness } from "./fixtures/harness";
import { createContentfulImporter } from "./importer";

const seen = vi.hoisted(() => [] as Array<number | undefined>);

vi.mock("../crawl", async (importOriginal) => {
  const original = await importOriginal<typeof import("../crawl")>();
  return {
    ...original,
    crawlSite: async (options: CrawlOptions) => {
      seen.push(options.hostIntervalMs);
      throw new Error("The public site is not read in this test.");
    }
  };
});

async function sampledInterval(
  deps: { hostIntervalMs?: number },
  hostIntervalMs?: number
): Promise<number | undefined> {
  const { mock, site } = harness();
  const importer = createContentfulImporter({
    fetch: mock.fetch,
    sleep: async () => undefined,
    ...deps
  });
  seen.length = 0;
  await importer.run({
    sourceUrl: FIXTURE_SITE,
    appOrigin: "https://app.test",
    siteId: "site-1",
    caps: { maxPages: 1000, maxDepth: 2, maxAssets: 1000 },
    fetchPage: site.fetchPage,
    secrets: { accessToken: mock.token },
    config: { spaceId: FIXTURE_SPACE, contentTypes: FIXTURE_CONTENT_TYPES },
    ...(hostIntervalMs === undefined ? {} : { hostIntervalMs })
  });
  expect(seen).toHaveLength(1);
  return seen[0];
}

describe("Contentful pacing of the public site", () => {
  it("passes the run's host interval to the crawl that samples the public site", async () => {
    expect(await sampledInterval({}, 1500)).toBe(1500);
  });

  it("lets the importer's own interval win, and leaves the default to the crawler", async () => {
    expect(await sampledInterval({ hostIntervalMs: 0 }, 1500)).toBe(0);
    expect(await sampledInterval({})).toBeUndefined();
  });
});
