/**
 * Content areas the importer found but does not implement.
 *
 * A pager, a "related stories" list, a video widget, a marketing form, and a
 * third-party embed are features, not page content. The importer only notices
 * them and records what it knows as data: where the area is, which field or
 * entry it came from, and the settings a plugin would need. It never renders a
 * pager or builds a listing.
 *
 * SEAM (#61): the plugin framework defines how importers hand areas to
 * plugins. When that contract lands, `handOffAreas` is the one function to
 * change: map each `DetectedArea` to the contract's registration call. Until
 * then, areas are written to `.flagstage/contentful/areas.json`, each page
 * marks the spot with a `data-flagstage-area` attribute, and the fidelity
 * report lists them so a person can see what was left to plugins.
 */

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

export type AreaHandOff = {
  /** Files to add to the snapshot. */
  files: Array<{ path: string; body: Uint8Array; contentType: string }>;
  /** Fidelity rows: what was left for a plugin. */
  plugins: Array<{ page: string; kind: string; detail: string }>;
};

export const AREAS_PATH = ".flagstage/contentful/areas.json";

/** SEAM (#61). See the file comment. */
export function handOffAreas(areas: readonly DetectedArea[]): AreaHandOff {
  const plugins = areas.map((area) => ({
    page: area.page ?? `(every ${area.contentType} page)`,
    kind: area.kind,
    detail: area.evidence
  }));
  return {
    files:
      areas.length === 0
        ? []
        : [
            {
              path: AREAS_PATH,
              body: new TextEncoder().encode(JSON.stringify({ version: 1, areas }, null, 2)),
              contentType: "application/json"
            }
          ],
    plugins
  };
}
