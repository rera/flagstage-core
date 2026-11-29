import { z } from "zod";

import { slugify } from "../collections";
import { escapeHtml } from "../facts";
import { registerPlugin } from "../registry";
import type { Claim, CollectionItem, CollectionRequest, PageFacts, SiteIndex } from "../types";
import { collectionList, findListAreas } from "./areas";
import { refList, resolveRef } from "./refs";

export const RELATED_PLUGIN_ID = "related";

const MODES = ["both", "references", "taxonomy"] as const;

/** Shared terms count for more when the taxonomy says more about a page. */
const WEIGHTS: Record<string, number> = { series: 3, category: 2 };
/** Bound work for a term shared by most of a large site. */
const MAX_TERM_CANDIDATES = 1_000;

const settingsSchema = z.object({
  limit: z.number().int().min(1).max(50).default(4).describe("Items in a related block."),
  mode: z
    .enum(MODES)
    .default("both")
    .describe(
      "both: pages the page points at first, then pages that share terms. references: only the pages it points at. taxonomy: only pages that share terms."
    ),
  taxonomies: z
    .array(z.string())
    .default([])
    .describe("Taxonomies whose shared terms count, such as category or tags. Empty is all."),
  sameType: z
    .boolean()
    .default(true)
    .describe("Only suggest pages of the same type when matching on shared terms.")
});

type Settings = z.output<typeof settingsSchema>;

const termIndexes = new WeakMap<SiteIndex, Map<string, PageFacts[]>>();

function pagesByTerm(index: SiteIndex): Map<string, PageFacts[]> {
  let map = termIndexes.get(index);
  if (!map) {
    map = new Map();
    for (const page of index.pages) {
      for (const [taxonomy, terms] of Object.entries(page.taxonomy)) {
        for (const term of terms) {
          const key = `${taxonomy}\0${slugify(term)}`;
          const list = map.get(key);
          if (list) list.push(page);
          else map.set(key, [page]);
        }
      }
    }
    for (const pages of map.values()) pages.sort(byRecency);
    termIndexes.set(index, map);
  }
  return map;
}

/**
 * Pages the page points at, in its order. Then pages that share terms with
 * it, best match first, then newest. The page itself is never in the list.
 */
export function relatedPages(
  request: CollectionRequest,
  settings: Pick<Settings, "mode" | "taxonomies" | "sameType">
): CollectionItem[] {
  const { page, index, args } = request;
  if (!page) return [];
  const mode = (MODES as readonly string[]).includes(args.mode ?? "")
    ? (args.mode as Settings["mode"])
    : settings.mode;
  const items: CollectionItem[] = [];
  const seen = new Set<string>([page.path]);
  if (mode !== "taxonomy") {
    for (const ref of [...page.refs, ...refList(args.refs)]) {
      const target = resolveRef(index, ref);
      if (!target || seen.has(target.path)) continue;
      seen.add(target.path);
      items.push({ page: target, slot: "recommended" });
    }
  }
  if (mode === "references") return items;
  const terms = pagesByTerm(index);
  const wanted = new Map<string, Set<string>>();
  const candidates = new Set<PageFacts>();
  for (const [taxonomy, list] of Object.entries(page.taxonomy)) {
    if (settings.taxonomies.length > 0 && !settings.taxonomies.includes(taxonomy)) continue;
    const wantedTerms = new Set(list.map(slugify));
    wanted.set(taxonomy, wantedTerms);
    for (const term of list) {
      const postings = terms.get(`${taxonomy}\0${slugify(term)}`) ?? [];
      let accepted = 0;
      for (const other of postings) {
        if (seen.has(other.path)) continue;
        if (settings.sameType && other.type !== page.type) continue;
        candidates.add(other);
        accepted += 1;
        if (accepted === MAX_TERM_CANDIDATES) break;
      }
    }
  }
  const scores = new Map<PageFacts, number>();
  for (const candidate of candidates) {
    let score = 0;
    for (const [taxonomy, wantedTerms] of wanted) {
      const shared = new Set(
        (candidate.taxonomy[taxonomy] ?? []).map(slugify).filter((term) => wantedTerms.has(term))
      );
      score += shared.size * (WEIGHTS[taxonomy] ?? 1);
    }
    if (score > 0) scores.set(candidate, score);
  }
  const ranked = [...scores.entries()].sort(
    ([a, left], [b, right]) => right - left || byRecency(a, b)
  );
  for (const [other] of ranked) items.push({ page: other, slot: "related" });
  return items;
}

function timeOf(page: PageFacts): number {
  const parsed = Date.parse(page.date);
  return Number.isFinite(parsed) ? parsed : 0;
}

function byRecency(a: PageFacts, b: PageFacts): number {
  return timeOf(b) - timeOf(a) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

const AREA = {
  words:
    /(^|[^a-z])(related|relatedposts|recommended|read-next|you-may-also-like|similar)([^a-z]|$)/,
  heading:
    /^(related|recommended|more (stories|articles|posts|like this|from)|read next|you (may|might) also like|keep reading|similar)/i
};

export const relatedPlugin = registerPlugin({
  id: RELATED_PLUGIN_ID,
  label: "Related content",
  description:
    "Related and recommended pages for each page: the pages it points at first, then pages that share a category, series, or tag.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        'Choose how many related pages a block shows and what counts as related. A page asks for them with a collection block: source="related".'
    },
    collections: ({ settings }) => ({
      related: (request) =>
        relatedPages(request, settings as Settings).slice(
          0,
          request.args.limit ? Number(request.args.limit) : (settings as Settings).limit
        )
    }),
    discover(page) {
      const areas = findListAreas(page.html, AREA, page.url, 2);
      return areas.map((area) => {
        const size = Math.min(area.links.length, 50);
        const attrs = `source="related" limit="${size}" refs="${escapeHtml(area.links.join(","))}"`;
        return {
          confidence: 0.75,
          region: { kind: "range" as const, start: area.start, end: area.end },
          replacement: collectionList(area, attrs),
          label: "related-list",
          config: { limit: size },
          evidence: `A list of ${area.links.length} related links on ${page.path}.`
        };
      });
    },
    importHints(claims: Claim[]) {
      const found = claims.filter((claim) => claim.label === "related-list");
      if (found.length < 2) return null;
      const counts = new Map<number, number>();
      for (const claim of found) {
        const limit = claim.config?.limit;
        if (typeof limit === "number") counts.set(limit, (counts.get(limit) ?? 0) + 1);
      }
      const limit = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
      return {
        enabled: true,
        settings: limit ? { limit } : {},
        note: `${found.length} related lists became collection blocks.`
      };
    },
    skills: () => [
      {
        slug: "related",
        name: "Related content",
        description: "How related and recommended pages are shown.",
        body: [
          "# Related content",
          "",
          '- A related list is a collection block, not hand-written links: `<!--#collection source="related" limit="4" --><li><a href="{{url}}">{{title}}</a></li><!--#collection /-->`.',
          "- Pages the page points at come first (`refs`), then pages that share a category, series, or tag. Change the count and the rules in the Related content plugin.",
          "- Do not copy the links from another page. They are chosen when the site is built."
        ].join("\n")
      }
    ]
  }
});
