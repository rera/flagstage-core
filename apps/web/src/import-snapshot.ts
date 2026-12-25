import type { BlobStore, OpenSource } from "@flagstage/storage";
import { mapLimit, openSource } from "@flagstage/storage";
import { DRIFT_MANIFEST_PATH, SITE_SKILL_PATH } from "@flagstage/importer";

import { pageLabel, flagPagePaths, readImportSummary, type ImportSummary } from "./import-review";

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
  const labels = new Map<string, string>();
  await mapLimit(flagPagePaths(report), 4, async (path) => {
    labels.set(path, pageLabel(path, await readText(source, path)));
  });
  const summary = readImportSummary({ stats, report, drift, skill, baseline, siteId, labels });
  const additional = [...source.refs.keys()].filter((path) =>
    path.startsWith(".flagstage/baseline-parts/")
  ).length;
  return baseline && additional ? { ...summary, pages: summary.pages + additional } : summary;
}

async function readText(source: OpenSource, path: string): Promise<string | null> {
  if (source.manifest?.files[path]?.downloadType) return null;
  const object = await source.get(path);
  if (!object) return null;
  return new TextDecoder().decode(object.body);
}
