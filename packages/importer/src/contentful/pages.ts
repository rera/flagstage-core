import type { ContentfulConfig } from "./config";
import type { ContentGraph } from "./graph";
import type { ModelAnalysis } from "./model";
import { expandPattern } from "./urlpattern";

export type SkippedEntry = { id: string; type: string; reason: string };

/**
 * Which path each page-role entry is published at. The path comes from the
 * type's URL pattern and the entry's own fields, so it is the same on every
 * run. An entry that is not imported but is a page type still gets a public
 * URL, so a link to it points at the live site instead of a missing page.
 */
export class PageIndex {
  private readonly imported = new Map<string, string>();
  readonly skipped: SkippedEntry[] = [];
  readonly collisions: Array<{ id: string; path: string; kept: string }> = [];

  constructor(
    private readonly graph: ContentGraph,
    private readonly model: ModelAnalysis,
    private readonly config: ContentfulConfig,
    /** Origin of the published site, such as https://www.example.com. */
    private readonly origin: string
  ) {}

  /** The path an entry would be published at, or null when its pattern has no value for it. */
  patternPath(id: string): string | null {
    const entry = this.graph.entry(id);
    if (!entry) return null;
    const analysis = this.model.types.get(entry.type);
    if (!analysis || analysis.role !== "page" || !analysis.urlPattern) return null;
    const dateField = analysis.fields.date;
    const dateValue = dateField ? entry.fields[dateField] : undefined;
    return expandPattern(analysis.urlPattern, {
      id: entry.id,
      type: entry.type,
      fields: entry.fields,
      date: typeof dateValue === "string" ? dateValue : entry.createdAt
    });
  }

  /** Assigns a path to every selected page entry. Entries with no path are listed in `skipped`. */
  async assign(selected: Map<string, string[]>) {
    this.imported.clear();
    const claims = new Map<string, Array<{ id: string; createdAt: string; path: string }>>();
    for (const [type, ids] of selected) {
      if (this.model.types.get(type)?.role !== "page") continue;
      for (const id of ids) {
        if (this.graph.records) await this.graph.prepare(id);
        const path = this.patternPath(id);
        if (!path) {
          this.skipped.push({
            id,
            type,
            reason: `The URL pattern ${this.model.types.get(type)?.urlPattern ?? ""} has no value for this entry.`
          });
          continue;
        }
        const key = path.toLowerCase();
        const list = claims.get(key) ?? [];
        list.push({ id, path, createdAt: this.graph.entry(id)?.createdAt ?? "" });
        claims.set(key, list);
      }
    }
    for (const list of claims.values()) {
      list.sort((left, right) =>
        left.createdAt === right.createdAt
          ? left.id < right.id
            ? -1
            : 1
          : left.createdAt < right.createdAt
            ? -1
            : 1
      );
      const first = list[0];
      if (!first) continue;
      const base = first.path;
      this.imported.set(first.id, base);
      for (const other of list.slice(1)) {
        const path = `${base}-${other.id
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "")
          .slice(0, 8)}`;
        this.imported.set(other.id, path);
        this.collisions.push({ id: other.id, path, kept: first.id });
      }
    }
  }

  /** Path of an imported page. */
  pathOf(id: string): string | undefined {
    return this.imported.get(id);
  }

  all(): Array<[string, string]> {
    return [...this.imported.entries()].sort((left, right) => (left[1] < right[1] ? -1 : 1));
  }

  /**
   * Where a link to this entry should go: the imported page, else the same
   * path on the live site, else nowhere.
   */
  href(id: string): string | undefined {
    const imported = this.imported.get(id);
    if (imported) return imported;
    const path = this.patternPath(id);
    if (!path) return undefined;
    return `${this.origin}${path}`;
  }

  private shapes: RegExp[] | null = null;

  /**
   * True when a path has the shape of a page this import publishes, such as
   * `/story/anything` for the pattern `/story/{slug}`. It does not need the
   * entry to be held, so a link to a page outside the sample still counts.
   * Patterns with no placeholder (a single page) are not shapes.
   */
  looksLikePage(path: string): boolean {
    if (!this.shapes) {
      this.shapes = [];
      for (const analysis of this.model.types.values()) {
        const pattern = analysis.urlPattern;
        if (analysis.role !== "page" || !pattern || !pattern.includes("{")) continue;
        const source = pattern
          .split(/(\{[^{}]+\})/)
          .map((part) =>
            part.startsWith("{") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          )
          .join("");
        this.shapes.push(new RegExp(`^${source}$`));
      }
    }
    const wanted = path.replace(/\/+$/, "") || "/";
    return this.shapes.some((shape) => shape.test(wanted));
  }
}
