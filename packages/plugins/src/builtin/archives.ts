import { z } from "zod";

import {
  COLLECTIONS_PATH,
  CollectionsError,
  parseCollectionsFile,
  selectFromIndex,
  slugify,
  type CollectionDefinition
} from "../collections";
import { renderFields } from "../fields";
import { registerPlugin } from "../registry";
import type { Claim, GeneratedFile, PageFacts, SiteIndex } from "../types";
import { internalPath } from "./areas";

export const ARCHIVES_PLUGIN_ID = "archives";

const DEFAULT_TEMPLATE = "_templates/archive.html";

const archive = z.object({
  collection: z
    .string()
    .regex(/^([a-z][a-z0-9-]*)?$/, "Use the name of a collection in .flagstage/collections.json.")
    .default("")
    .describe("The collection whose pages get archives. Empty is every page in the index."),
  taxonomy: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/, "Use lowercase letters, digits, and dashes.")
    .default("category")
    .describe("category, series, tags, or a taxonomy a page names with flagstage:taxonomy."),
  base: z
    .string()
    .regex(/^\/[^?#]*\{term\}[^?#]*$/, "A base path starts with /, has {term}, and has no query.")
    .refine(
      (value) => !value.includes("//") && !value.split("/").includes(".."),
      "Not a safe path."
    )
    .describe(
      "Where each archive lives. {term} is the term as an address, such as /category/{term}."
    ),
  title: z.string().default("{term}").describe("The page title. {term} and {taxonomy} fill in."),
  template: z
    .string()
    .regex(/^(_templates\/[^\\]+)?$/, "A template is a file under _templates/.")
    .refine(
      (value) =>
        value === "" ||
        !value.split("/").some((part) => part === "" || part === "." || part === ".."),
      "A template is a file under _templates/."
    )
    .default("")
    .describe(
      "A page template under _templates/. Empty uses _templates/archive.html, then a plain page."
    )
});

const settingsSchema = z
  .object({
    archives: z
      .array(archive)
      .default([])
      .describe(
        "Each entry gives one taxonomy of one collection an archive page for every term. Nothing is generated until an entry is added."
      )
  })
  .superRefine((value, ctx) => {
    const bases = new Set<string>();
    for (const [index, entry] of value.archives.entries()) {
      if (bases.has(entry.base)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["archives", index, "base"],
          message: "Duplicate archive base path."
        });
      }
      bases.add(entry.base);
    }
  });

type Settings = z.output<typeof settingsSchema>;
type Archive = Settings["archives"][number];

function definition(readFile: (path: string) => string | null, name: string): CollectionDefinition {
  if (name === "") return {};
  const found = parseCollectionsFile(readFile(COLLECTIONS_PATH))?.collections[name];
  if (!found)
    throw new CollectionsError(`Archive collection "${name}" is not in ${COLLECTIONS_PATH}.`);
  return found;
}

const selections = new WeakMap<SiteIndex, Map<string, PageFacts[]>>();

function pagesOf(
  index: SiteIndex,
  readFile: (path: string) => string | null,
  name: string
): PageFacts[] {
  let byName = selections.get(index);
  if (!byName) {
    byName = new Map();
    selections.set(index, byName);
  }
  let pages = byName.get(name);
  if (!pages) {
    pages = selectFromIndex(index, definition(readFile, name), null);
    byName.set(name, pages);
  }
  return pages;
}

function termsOf(
  pages: PageFacts[],
  taxonomy: string
): Map<string, { label: string; pages: PageFacts[] }> {
  const terms = new Map<string, { label: string; pages: PageFacts[] }>();
  for (const page of pages) {
    for (const term of page.taxonomy[taxonomy] ?? []) {
      const key = slugify(term);
      const entry = terms.get(key);
      if (!entry) terms.set(key, { label: term, pages: [page] });
      else {
        if (termIdentity(entry.label) !== termIdentity(term)) {
          throw new CollectionsError(
            `Taxonomy terms "${entry.label}" and "${term}" both use the archive slug "${key}".`
          );
        }
        if (!entry.pages.includes(page)) entry.pages.push(page);
      }
    }
  }
  return terms;
}

function termIdentity(term: string): string {
  return term
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function defaultPage(readFile: (path: string) => string | null): string {
  const header = readFile("_inc/header.html") !== null;
  const footer = readFile("_inc/footer.html") !== null;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{{archive.title}}</title>
</head>
<body>
${header ? '<!--#include virtual="/_inc/header.html" -->\n' : ""}<main>
<h1>{{archive.title}}</h1>
<!--#collection source="archive" collection="{{archive.collection}}" taxonomy="{{archive.taxonomy}}" term="{{archive.slug}}" limit="500" /-->
</main>
${footer ? '<!--#include virtual="/_inc/footer.html" -->\n' : ""}</body>
</html>
`;
}

function archivePath(base: string, term: string): string {
  return `${base.replace("{term}", term).replace(/^\/|\/$/g, "")}/index.html`;
}

function archiveFiles(
  settings: Settings,
  index: SiteIndex,
  readFile: (path: string) => string | null
): GeneratedFile[] {
  const files: GeneratedFile[] = [];
  for (const entry of settings.archives) {
    const named = entry.template !== "";
    const template = readFile(named ? entry.template : DEFAULT_TEMPLATE) ?? defaultPage(readFile);
    if (named && readFile(entry.template) === null) {
      throw new Error(`Archive template "${entry.template}" does not exist.`);
    }
    const terms = termsOf(pagesOf(index, readFile, entry.collection), entry.taxonomy);
    for (const [slug, term] of [...terms].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const title = entry.title
        .replaceAll("{term}", term.label)
        .replaceAll("{taxonomy}", entry.taxonomy);
      files.push({
        path: archivePath(entry.base, slug),
        replaces: true,
        body: renderFields(
          template,
          {
            "archive.title": title,
            "archive.term": term.label,
            "archive.slug": slug,
            "archive.taxonomy": entry.taxonomy,
            "archive.collection": entry.collection,
            "archive.count": term.pages.length
          },
          { lenient: true }
        )
      });
    }
  }
  return files;
}

const SEGMENTS: Record<string, string> = {
  category: "category",
  categories: "category",
  series: "series"
};

type Found = { taxonomy: string; base: string };

function archiveAt(path: string): Found | null {
  const match = /^(category|categories|series)\/([^/]+?)(?:\/index\.html?|\.html?)?$/i.exec(path);
  const taxonomy = SEGMENTS[(match?.[1] ?? "").toLowerCase()];
  if (!match || !taxonomy) return null;
  return { taxonomy, base: `/${match[1]}/{term}` };
}

export const archivesPlugin = registerPlugin({
  id: ARCHIVES_PLUGIN_ID,
  label: "Taxonomy archives",
  description:
    "A page for every category, series, or other term of a collection. Off for a site that has no archive pages, and nothing is generated until an archive is added.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Choose which taxonomy of which collection gets an archive page for each term, and where those pages live."
    },
    claimedPaths: ({ settings }) =>
      (settings as Settings).archives.map((entry) => archivePath(entry.base, "{section}")),
    generate: ({ settings, index, readFile }) =>
      archiveFiles(settings as Settings, index, readFile),
    collections: ({ readFile }) => ({
      archive: ({ index, args }) => {
        const taxonomy = args.taxonomy ?? "";
        const term = args.term ?? "";
        if (taxonomy === "" || term === "") {
          throw new CollectionsError('An archive block needs taxonomy="..." and term="...".');
        }
        const pages = pagesOf(index, readFile, args.collection ?? "");
        return pages
          .filter((page) =>
            (page.taxonomy[taxonomy] ?? []).some((value) => slugify(value) === term)
          )
          .map((page) => ({ page }));
      }
    }),
    discover(page) {
      const found = archiveAt(page.path);
      if (!found) return null;
      const targets = new Set<string>();
      for (const link of page.html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
        const target = internalPath(link[1] ?? link[2] ?? "", page.url);
        if (target) targets.add(target);
      }
      if (targets.size < 3) return null;
      return {
        confidence: 0.7,
        region: null,
        label: found.taxonomy,
        config: { archives: [{ collection: "", taxonomy: found.taxonomy, base: found.base }] },
        evidence: `${page.path} lists ${targets.size} pages for one ${found.taxonomy} term.`
      };
    },
    importHints(claims: Claim[]) {
      const pages = new Map<string, Set<string>>();
      const entries = new Map<string, Archive>();
      for (const claim of claims) {
        for (const entry of (claim.config?.archives ?? []) as Archive[]) {
          entries.set(entry.base, entry);
          const set = pages.get(entry.base) ?? new Set<string>();
          set.add(claim.page);
          pages.set(entry.base, set);
        }
      }
      const archives = [...entries.values()].filter(
        (entry) => (pages.get(entry.base)?.size ?? 0) >= 2
      );
      if (archives.length === 0) return null;
      return {
        enabled: true,
        settings: { archives },
        note: `Archive pages found for ${archives.map((entry) => entry.taxonomy).join(", ")}.`
      };
    },
    skills: () => [
      {
        slug: "archives",
        name: "Taxonomy archives",
        description: "How category and series pages are generated.",
        body: [
          "# Taxonomy archives",
          "",
          "- Archive pages are generated from the content index on every publish, one for each term. Do not edit them.",
          '- To change how one looks, edit `_templates/archive.html`. Its list is a collection block: `<!--#collection source="archive" collection="{{archive.collection}}" taxonomy="{{archive.taxonomy}}" term="{{archive.slug}}" -->...<!--#collection /-->`.',
          "- Add or remove an archive in the Taxonomy archives plugin. A site with no archives gets no archive pages."
        ].join("\n")
      }
    ]
  }
});
