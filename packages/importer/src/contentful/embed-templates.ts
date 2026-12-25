import { buildData, candidatesOf, type FieldTypes } from "./data";
import { deriveTemplate, type BlockRows, type Derived, type Sample } from "./derive";
import type { RenderEnv } from "./env";
import type { ContentGraph } from "./graph";
import { isLink, type Resolved } from "./locale";
import type { ModelAnalysis } from "./model";
import { refineTemplate } from "./refine";
import { isFormEntry, renderForm } from "./sections";
import { renderTemplate } from "./template";

/**
 * Templates for the entries a page is made of.
 *
 * A page template renders its sections as one `{{{cf.sectionsHtml}}}` block,
 * and the generic section markup does not look like the site. But the sampled
 * pages show each section as the site renders it. This pass takes those rows,
 * pairs each with the entry it shows, and derives a template for the entry's
 * content type in the same way a page template is derived. The result is
 * saved as `_templates/cf-embed-<type>.html`, and an embedded entry of that
 * type is rendered from it, wherever it is embedded.
 *
 * A type that could not be derived, or an entry in a rich text body, keeps the
 * generic markup.
 */

export const EMBED_KEY = "embed:";

export function embedTemplatePath(typeId: string): string {
  return `_templates/cf-embed-${typeId}.html`;
}

export type PageSample = Sample & { id: string; path: string };

export type EmbedDerived = {
  typeId: string;
  html: string;
  derived: Derived;
  urls: string[];
};

export async function deriveEmbedTemplates(input: {
  /** The block rows found in derived page templates. */
  blocks: ReadonlyArray<BlockRows>;
  /** Types that already have a template, such as one kept from the previous import. */
  skip: ReadonlySet<string>;
  graph: ContentGraph;
  model: ModelAnalysis;
  fieldTypes: FieldTypes;
  origin: string;
  envFor: (entry: Resolved) => RenderEnv;
  looksLikePage: (path: string) => boolean;
}): Promise<EmbedDerived[]> {
  const byType = new Map<string, Sample[]>();
  const seen = new Set<string>();
  for (const block of input.blocks) {
    const page = block.sample as PageSample;
    const owner = await input.graph.prepare(page.id);
    const raw = owner?.fields[block.list];
    if (!Array.isArray(raw)) continue;
    const links = raw
      .filter(isLink)
      .filter(
        (item) =>
          item.sys.linkType === "Entry" &&
          (input.graph.records?.entries ?? input.graph.entries).has(item.sys.id)
      );
    for (const row of block.rows) {
      const id = links[row.index]?.sys.id;
      if (!id || seen.has(id)) continue;
      const target = await input.graph.prepare(
        id,
        (entry) => {
          if (!input.skip.has(entry.type))
            candidatesOf(buildData(entry, input.envFor(entry), input.fieldTypes));
        },
        "sample"
      );
      if (!target || input.skip.has(target.type)) continue;
      seen.add(target.id);
      const data = buildData(target, input.envFor(target), input.fieldTypes);
      const list = byType.get(target.type) ?? [];
      // A form entry keeps its generated markup: its fields, and the key its submissions are stored under,
      // are per entry. A form in any other section is the site's own, and stays as the crawl mapped it.
      const html = isFormEntry(target)
        ? row.html.replace(/<form[\s>][\s\S]*?<\/form>/i, "{{{cf.formHtml}}}")
        : row.html;
      list.push({ url: page.url, html, data, candidates: candidatesOf(data) });
      byType.set(target.type, list);
    }
  }
  const out: EmbedDerived[] = [];
  for (const [typeId, samples] of [...byType].sort(([left], [right]) => (left < right ? -1 : 1))) {
    const analysis = input.model.types.get(typeId);
    const derived = deriveTemplate(samples, {
      bodyPath: analysis?.fields.body ? "body" : undefined,
      origin: input.origin,
      looksLikePage: input.looksLikePage,
      selfPaths: () => ""
    });
    if (!derived) continue;
    out.push({
      typeId,
      html: refineTemplate(derived.html, derived.base, input.origin),
      derived,
      urls: [...new Set(samples.map((sample) => sample.url))]
    });
  }
  return out;
}

/** Renders an embedded entry from its type's template, or returns null to use the generic markup. */
export function embedRenderer(
  templates: ReadonlyMap<string, string>,
  fieldTypes: FieldTypes
): NonNullable<RenderEnv["embedTemplate"]> {
  return (entry, env) => {
    const html = templates.get(entry.type);
    if (html === undefined) return null;
    const data = buildData(entry, env, fieldTypes);
    const form = html.includes("{{{cf.formHtml}}}") ? renderForm(entry, env) : null;
    if (form) data.formHtml = { html: form, text: "" };
    return renderTemplate(html, data, env.graph);
  };
}
