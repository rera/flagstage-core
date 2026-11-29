import type { ImportOptions, PreviousSource } from "../../interface";
import type { ImportResult } from "../../types";
import { createContentfulImporter } from "../importer";
import {
  buildSpace,
  createPublicSite,
  FIXTURE_SITE,
  FIXTURE_SPACE,
  MockContentful,
  FIXTURE_CONTENT_TYPES,
  type MockOptions,
  type PublicSiteOptions,
  type SpaceOptions
} from "./index";

const decoder = new TextDecoder();

/** A mock space, a mock public site, and an importer wired to both. */
export function harness(
  options: {
    space?: SpaceOptions;
    mock?: MockOptions;
    site?: PublicSiteOptions;
  } = {}
) {
  const space = buildSpace(options.space);
  const mock = new MockContentful(space, options.mock);
  const site = createPublicSite(space, options.site);
  const sleeps: number[] = [];
  const importer = createContentfulImporter({
    fetch: mock.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    hostIntervalMs: 0
  });
  const baseConfig = { spaceId: FIXTURE_SPACE, contentTypes: FIXTURE_CONTENT_TYPES };

  function run(
    config: Record<string, unknown> = {},
    extra: Partial<ImportOptions> = {}
  ): Promise<ImportResult> {
    return importer.run({
      sourceUrl: FIXTURE_SITE,
      appOrigin: "https://app.test",
      siteId: "site-1",
      caps: { maxPages: 1000, maxDepth: 2, maxAssets: 1000 },
      fetchPage: site.fetchPage,
      secrets: { accessToken: mock.token },
      config: { ...baseConfig, ...config },
      ...extra
    });
  }

  return { space, mock, site, importer, run, sleeps };
}

export function fileMap(result: ImportResult): Map<string, Uint8Array> {
  return new Map([...result.pages, ...result.assets].map((file) => [file.path, file.body]));
}

export function textOf(result: ImportResult, path: string): string {
  const body = fileMap(result).get(path);
  if (!body) throw new Error(`No file ${path}`);
  return decoder.decode(body);
}

export function previousFrom(result: ImportResult): PreviousSource {
  const files = fileMap(result);
  return async (path) => files.get(path) ?? null;
}

export function storyPaths(result: ImportResult): string[] {
  return result.pages
    .map((file) => file.path)
    .filter((path) => path.startsWith("story/"))
    .sort();
}
