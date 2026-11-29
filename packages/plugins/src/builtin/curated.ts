import { z } from "zod";

import { CollectionsError, slugify } from "../collections";
import { escapeHtml } from "../facts";
import { registerPlugin } from "../registry";
import type { Claim, CollectionItem, SiteIndex } from "../types";
import { collectionList, findListAreas } from "./areas";
import { refKey, resolveRef } from "./refs";

export const CURATED_PLUGIN_ID = "curated";

const list = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/, "Use lowercase letters, digits, and dashes."),
  title: z.string().default(""),
  lead: z
    .string()
    .default("")
    .describe("The page pinned first, by site path such as /news/story or by id."),
  top: z
    .array(z.string())
    .default([])
    .describe("Pages pinned after the lead, in order, by site path or id.")
});

const settingsSchema = z
  .object({
    lists: z
      .array(list)
      .default([])
      .describe('Hand-picked lists. A collection block shows one with source="curated" list="id".')
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const [index, entry] of value.lists.entries()) {
      if (seen.has(entry.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["lists", index, "id"],
          message: "Duplicate list id."
        });
      }
      seen.add(entry.id);
    }
  });

type Settings = z.output<typeof settingsSchema>;

/** The pinned pages of one list: the lead first, then the top items. A pin with no page is skipped. */
export function curatedItems(
  settings: Pick<Settings, "lists">,
  name: string,
  index: SiteIndex
): CollectionItem[] {
  const entry = settings.lists.find((candidate) => candidate.id === name);
  if (!entry) throw new CollectionsError(`The Curated plugin has no list "${name}".`);
  const items: CollectionItem[] = [];
  const seen = new Set<string>();
  const pins: Array<[string, "lead" | "top"]> = [
    ...(entry.lead ? ([[entry.lead, "lead"]] as Array<[string, "lead" | "top"]>) : []),
    ...entry.top.map((ref): [string, "lead" | "top"] => [ref, "top"])
  ];
  for (const [ref, slot] of pins) {
    const page = resolveRef(index, ref);
    if (!page || seen.has(page.path)) continue;
    seen.add(page.path);
    items.push({ page, slot });
  }
  return items;
}

const AREA = {
  words:
    /(^|[^a-z])(featured|top-stories|editors?-picks?|pinned|spotlight|lead-stories|headlines)([^a-z]|$)/,
  heading:
    /^(featured|top stor(y|ies)|editors?['’]?s? picks?|spotlight|in the spotlight|headlines|latest headlines|pinned)/i
};

function listId(path: string, taken: Set<string>): string {
  const stem = path.replace(/\/?index\.html?$/i, "").replace(/\.html?$/i, "");
  const base = stem === "" ? "home" : slugify(stem);
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

export const curatedPlugin = registerPlugin({
  id: CURATED_PLUGIN_ID,
  label: "Curated collections",
  description: "Lists an editor pins by hand, a lead and top items, for a home page or a hub.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        'Pin pages to a list. A page shows a list with a collection block: source="curated" list="home". A pinned page that is unpublished drops out of the list.'
    },
    collections: ({ settings }) => ({
      curated: ({ args, index }) => {
        const name = args.list ?? "";
        if (name === "") throw new CollectionsError('A curated block needs list="id".');
        return curatedItems(settings as Settings, name, index);
      }
    }),
    discover(page) {
      const taken = new Set<string>();
      return findListAreas(page.html, AREA, page.url, 2).map((area) => {
        const id = listId(page.path, taken);
        const [lead = "", ...top] = area.links;
        const attrs = `source="curated" list="${escapeHtml(id)}" limit="${Math.min(area.links.length, 50)}"`;
        return {
          confidence: 0.7,
          region: { kind: "range" as const, start: area.start, end: area.end },
          replacement: collectionList(area, attrs),
          label: "curated-list",
          config: { lists: [{ id, lead, top }] },
          evidence: `A hand-picked list of ${area.links.length} links on ${page.path}.`
        };
      });
    },
    importHints(claims: Claim[], ctx) {
      const known = new Set(ctx.paths.map((path) => refKey(`/${path}`)));
      const lists: Array<{ id: string; lead: string; top: string[] }> = [];
      for (const claim of claims) {
        if (claim.label !== "curated-list") continue;
        const entries = (claim.config?.lists ?? []) as Array<{
          id: string;
          lead: string;
          top: string[];
        }>;
        for (const entry of entries) {
          const links = [entry.lead, ...entry.top].filter((link) => known.has(refKey(link)));
          if (links.length < 2) return null;
          lists.push({ id: entry.id, lead: links[0] ?? "", top: links.slice(1) });
        }
      }
      if (lists.length === 0) return null;
      return {
        enabled: true,
        settings: { lists },
        note: `${lists.length} hand-picked lists became curated collections.`
      };
    },
    agentTools: () => [
      {
        name: "pin",
        description:
          "Set the pinned pages of a curated list. lead is one site path or id. top is a list of them, in order. A list that does not exist is created.",
        input: {
          type: "object",
          properties: {
            list: { type: "string" },
            lead: { type: "string" },
            top: { type: "array", items: { type: "string" } }
          },
          required: ["list"],
          additionalProperties: false
        },
        run: ({ input, settings, setSettings }) => {
          const call = (input ?? {}) as { list?: string; lead?: string; top?: string[] };
          const id = typeof call.list === "string" ? call.list.trim() : "";
          if (!/^[a-z][a-z0-9-]*$/.test(id)) {
            return {
              body: null,
              error: "Give a list id in lowercase letters, digits, and dashes."
            };
          }
          const current = settings as Settings;
          const existing = current.lists.find((entry) => entry.id === id);
          const next = {
            id,
            title: existing?.title ?? "",
            lead: typeof call.lead === "string" ? call.lead.trim() : (existing?.lead ?? ""),
            top: Array.isArray(call.top)
              ? call.top.filter((item) => typeof item === "string").map((item) => item.trim())
              : (existing?.top ?? [])
          };
          setSettings({
            lists: [...current.lists.filter((entry) => entry.id !== id), next].sort((a, b) =>
              a.id < b.id ? -1 : 1
            )
          });
          return { body: { ok: true, list: id } };
        }
      }
    ],
    skills: () => [
      {
        slug: "curated",
        name: "Curated collections",
        description: "How hand-picked lists are kept on this site.",
        body: [
          "# Curated collections",
          "",
          '- A hand-picked list is a collection block with `source="curated" list="id"`. The pages in it are set in the Curated collections plugin, not in the page.',
          "- Use the pin tool to change the lead or the top items. The lead shows first.",
          "- A pinned page that is not in the site is skipped, so the page still publishes."
        ].join("\n")
      }
    ]
  }
});
