/**
 * Content areas the importer found but does not implement.
 *
 * A pager, a "related stories" list, a video widget, a marketing form, and a
 * third-party embed are features, not page content. The importer only notices
 * them and leaves a marker in the page: an element with `data-flagstage-area`,
 * `data-flagstage-kind`, and `data-flagstage-config` attributes. It never
 * renders a pager or builds a listing.
 *
 * The plugin framework takes it from there. `runImport` hands every page to
 * each plugin's `discover`, and a plugin claims the kinds it handles with
 * `findAreas` (Embeds takes video, Forms takes form, Pagination takes lists of
 * links, Tags takes the scripts inside embedded markup). A marker no plugin
 * claims stays in the page and is listed in the import's fidelity report.
 *
 * The kinds are a contract with those plugins: an entry-level `video` area's
 * config carries `provider` and `id`. A video found while deriving a template
 * is resolved from the rendered page's structured source.
 */

import type { CapturedFile, SourceData } from "../types";
import type { Resolved } from "./locale";

export const AREA_KINDS = [
  "embed",
  "video",
  "form",
  "related",
  "listing",
  "pagination",
  "promo",
  "consent-script"
] as const;
export type AreaKind = (typeof AREA_KINDS)[number];

export type DetectedArea = {
  /** Stable across re-imports. Also written on the page as `data-flagstage-area`. */
  id: string;
  kind: AreaKind;
  /** Where it was noticed. `model` is the content model, `entry` an embedded entry, `template` a sampled public page. */
  origin: "model" | "entry" | "template";
  contentType: string;
  field?: string;
  /** Entry the area belongs to. Absent for areas found in a template, which apply to every page of the type. */
  entryId?: string;
  /** Page path, for an area tied to one page. */
  page?: string;
  /** One plain sentence on what was seen. */
  evidence: string;
  /** Settings a plugin would read. Data only. */
  config: Record<string, unknown>;
};

export class AreaCollector {
  private readonly byId = new Map<string, DetectedArea>();

  add(area: DetectedArea): void {
    if (!this.byId.has(area.id)) this.byId.set(area.id, area);
  }

  list(): DetectedArea[] {
    return [...this.byId.values()].sort((left, right) => (left.id < right.id ? -1 : 1));
  }
}

/** Escapes a JSON config so it can sit in a double-quoted HTML attribute. */
export function areaAttributes(area: DetectedArea): string {
  const json = JSON.stringify(area.config)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
  return `data-flagstage-area="${area.id}" data-flagstage-kind="${area.kind}" data-flagstage-config="${json}"`;
}

export const ENTRY_SOURCE_KIND = "contentful.entry";

/**
 * The structured record of an entry, in the shape plugin discovery reads for a
 * Contentful page. Plugins use it to claim an entry or a field that has no HTML
 * to cut.
 */
export function entrySource(entry: Resolved): SourceData {
  return {
    kind: ENTRY_SOURCE_KIND,
    data: { sys: { id: entry.id, contentType: entry.type }, fields: entry.fields }
  };
}

export const AREAS_PATH = ".flagstage/contentful/areas.json";

/**
 * What the importer noticed, as data: where each area is, the field or entry
 * it came from, and one sentence of evidence. Discovery decides which plugin
 * takes an area. This file is the record of what was seen.
 */
export function areaRecord(areas: readonly DetectedArea[]): CapturedFile[] {
  if (areas.length === 0) return [];
  return [
    {
      path: AREAS_PATH,
      body: new TextEncoder().encode(JSON.stringify({ version: 1, areas }, null, 2)),
      contentType: "application/json"
    }
  ];
}
