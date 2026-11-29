import type { ImportOptions } from "../../interface";
import type { ImportResult } from "../../types";
import { createContentfulImporter } from "../importer";
import {
  buildGroupSpace,
  createGroupSite,
  FIXTURE_SITE,
  FIXTURE_SPACE,
  GROUP_CONTENT_TYPES,
  MockContentful,
  type GroupSiteOptions,
  type SpaceOptions
} from "./index";

/** A mock space with the template group content, its published stand-in, and an importer wired to both. */
export function groupHarness(
  options: { space?: SpaceOptions; site?: GroupSiteOptions; siteId?: string } = {}
) {
  const space = buildGroupSpace(options.space);
  const mock = new MockContentful(space);
  const site = createGroupSite(space, options.site);
  const importer = createContentfulImporter({
    fetch: mock.fetch,
    sleep: async () => {},
    hostIntervalMs: 0
  });

  function run(
    config: Record<string, unknown> = {},
    extra: Partial<ImportOptions> = {}
  ): Promise<ImportResult> {
    return importer.run({
      sourceUrl: options.site?.origin ?? FIXTURE_SITE,
      appOrigin: "https://app.test",
      siteId: options.siteId ?? "5b6c7d8e-1234-4abc-9def-0123456789ab",
      caps: { maxPages: 1000, maxDepth: 2, maxAssets: 1000 },
      fetchPage: site.fetchPage,
      secrets: { accessToken: mock.token },
      config: { spaceId: FIXTURE_SPACE, contentTypes: GROUP_CONTENT_TYPES, ...config },
      ...extra
    });
  }

  return { space, mock, site, importer, run };
}
