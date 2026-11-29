import type { AreaCollector } from "./areas";
import type { AssetPlan } from "./assets";
import type { ContentGraph } from "./graph";
import type { Resolved } from "./locale";
import type { ModelAnalysis } from "./model";
import type { PageIndex } from "./pages";

export type RenderNote = {
  /** Page path, or the entry ID when the entry is not a page. */
  page: string;
  kind: string;
  detail: string;
};

/** Where embedded forms post, and a place to record them so the Forms plugin can list them. */
export type FormSink = {
  action(formKey: string): string;
  add(form: { formKey: string; name: string; page: string }): void;
};

/** Everything a renderer reads. Renderers never fetch. */
export type RenderEnv = {
  graph: ContentGraph;
  model: ModelAnalysis;
  pages: PageIndex;
  assets: AssetPlan;
  areas: AreaCollector;
  notes: RenderNote[];
  /** The page being rendered. */
  page: { id: string; path: string; type: string };
  /** Embedded entries being rendered, outermost first. Stops a cycle. */
  stack: string[];
  /** Renders an embedded entry from a template derived for its type. Null means use the generic markup. */
  embedTemplate?: (entry: Resolved, env: RenderEnv) => string | null;
  /** Set by an import that can store form submissions. Without it, an embedded form is left as an area. */
  forms?: FormSink;
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/'/g, "&#39;");
}

/** Allows http, https, mailto, tel, and site-relative links. Everything else (javascript:, data:) becomes #. */
export function safeHref(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("#") || trimmed.startsWith("?")) return trimmed;
  try {
    const url = new URL(trimmed);
    if (["http:", "https:", "mailto:", "tel:"].includes(url.protocol)) return trimmed;
  } catch {
    return "#";
  }
  return "#";
}
