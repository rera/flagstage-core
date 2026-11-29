import type { BlobStore, OpenSource } from "@flagstage/storage";
import { openSource } from "@flagstage/storage";
import { DRIFT_MANIFEST_PATH, SITE_SKILL_PATH } from "@flagstage/importer";

import { flagPagePaths, readImportSummary, type ImportSummary } from "./import-review";

const BASELINE_PATH = ".flagstage/baseline.json";

export async function readSnapshotImport(
  store: BlobStore,
  storagePrefix: string,
  stats: unknown,
  report: unknown,
  siteId: string
): Promise<ImportSummary> {
  const source = await openSource(store, storagePrefix);
  const [drift, skill, baseline] = await Promise.all([
    readText(source, DRIFT_MANIFEST_PATH),
    readText(source, SITE_SKILL_PATH),
    readText(source, BASELINE_PATH)
  ]);
  const pagesHtml = new Map<string, string | null>();
  await Promise.all(
    flagPagePaths(report).map(async (path) => {
      pagesHtml.set(path, await readText(source, path));
    })
  );
  return readImportSummary({ stats, report, drift, skill, baseline, siteId, pagesHtml });
}

async function readText(source: OpenSource, path: string): Promise<string | null> {
  const object = await source.get(path);
  if (!object) return null;
  return new TextDecoder().decode(object.body);
}
