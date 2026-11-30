import { MAX_IMPORT_MAX_ASSETS, MAX_IMPORT_MAX_PAGES } from "@flagstage/config";
import { getImporterSettings } from "@flagstage/core";
import type { Database } from "@flagstage/db";

import type { ImportCaps } from "./types";

/** Caps one run may set for itself, ahead of the platform importer settings. */
export type CapOverrides = { maxPages?: number; maxAssets?: number };

function checkedCap(name: string, value: number | undefined, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max.toLocaleString("en-US")}.`);
  }
  return value;
}

/**
 * The first defined value for each cap, checked against the platform bounds.
 * Callers list their sources from strongest to weakest, such as a CLI flag
 * and then an environment variable. A value outside the bounds is an error,
 * not a clamp, so a mistyped cap does not silently become another number.
 */
export function mergeCapOverrides(...layers: Array<CapOverrides | undefined>): CapOverrides {
  const first = (pick: (layer: CapOverrides) => number | undefined) =>
    layers.map((layer) => (layer ? pick(layer) : undefined)).find((value) => value !== undefined);
  const maxPages = checkedCap(
    "maxPages",
    first((layer) => layer.maxPages),
    MAX_IMPORT_MAX_PAGES
  );
  const maxAssets = checkedCap(
    "maxAssets",
    first((layer) => layer.maxAssets),
    MAX_IMPORT_MAX_ASSETS
  );
  return {
    ...(maxPages === undefined ? {} : { maxPages }),
    ...(maxAssets === undefined ? {} : { maxAssets })
  };
}

/**
 * Page and asset caps for one import.
 *
 * This is the only function that chooses them. Each of `maxPages` and
 * `maxAssets` is the run's override when it has one, and otherwise the
 * platform importer setting (5,000 and 20,000 when the row is missing).
 * `maxDepth` stays the value for this run.
 */
export async function readImportCaps(
  db: Database,
  maxDepth: number,
  overrides: CapOverrides = {}
): Promise<ImportCaps> {
  const run = mergeCapOverrides(overrides);
  const settings = await getImporterSettings(db);
  return {
    maxPages: run.maxPages ?? settings.maxPages,
    maxAssets: run.maxAssets ?? settings.maxAssets,
    maxDepth
  };
}
