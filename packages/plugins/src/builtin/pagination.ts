import { z } from "zod";

import { findAreas } from "../areas";
import { decodeEntities, escapeHtml, extractPageFacts, publicUrl } from "../facts";
import { factsContext, renderFields } from "../fields";
import { registerPlugin } from "../registry";
import type {
  ClientModule,
  Claim,
  DiscoverClaim,
  EdgeRule,
  GeneratedFile,
  PageFacts,
  SiteIndex
} from "../types";

export const PAGINATION_PLUGIN_ID = "pagination";

/** A site that has this file is served by the older listing engine, and this plugin stands down. */
const LEGACY_LISTINGS = ".flagstage/listings.json";

/** Area kinds an importer uses for a list of links to other pages. */
const LIST_AREAS = ["related", "listing", "pagination"];

const MODES = ["numbered", "prev-next", "load-more", "infinite"] as const;
const SCHEMES = ["path", "offset", "page"] as const;

type Mode = (typeof MODES)[number];
type Scheme = (typeof SCHEMES)[number];

const group = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "Use lowercase letters, digits, and dashes."),
  title: z.string().default(""),
  match: z.enum(["all", "section", "tag"]).default("all"),
  /** Where the list lives, such as `/news`. A section or tag list names its token: `/sections/{section}`. */
  base: z
    .string()
    .regex(/^\/[^?#]*$/, "A base path starts with / and has no query or fragment.")
    .refine((value) => value === "/" || !value.endsWith("/"), "A base path has no trailing slash.")
    .refine(
      (value) => !value.includes("//") && !value.split("/").includes(".."),
      "Not a safe path."
    ),
  pageSize: z.number().int().min(1).max(200).optional()
});

const settingsSchema = z
  .object({
    mode: z.enum(MODES).default("numbered").describe("How visitors move between pages."),
    pageSize: z.number().int().min(1).max(200).default(24).describe("Items on each page."),
    order: z.enum(["newest-first", "oldest-first"]).default("newest-first"),
    numbering: z
      .enum(["fresh", "stable"])
      .default("fresh")
      .describe(
        "fresh: page 1 is the newest items, and pages shift when something is published. stable: page 1 is the oldest, a page keeps its items, and the list's own address shows the newest full page."
      ),
    urlScheme: z
      .enum(SCHEMES)
      .default("path")
      .describe("path: /news/page/2/. offset: /news?offset=24. page: /news?page=2."),
    canonical: z
      .enum(["self", "base"])
      .default("self")
      .describe(
        "Which address a page names as canonical. base points every page at the list's own address."
      ),
    origin: z
      .string()
      .default("")
      .describe(
        "Public origin, such as https://www.example.com. Canonical and prev/next links use it when set."
      ),
    template: z.string().default("_templates/listing.html"),
    groups: z.array(group).default([
      { id: "news", title: "News", match: "all", base: "/news" },
      {
        id: "section",
        title: "{section}",
        match: "section",
        base: "/sections/{section}"
      },
      { id: "tag", title: "{tag}", match: "tag", base: "/tags/{tag}" }
    ])
  })
  .superRefine((value, ctx) => {
    if (value.numbering === "stable" && value.urlScheme !== "path") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["numbering"],
        message: "Stable numbering needs the path URL scheme."
      });
    }
    if (value.numbering === "stable" && (value.mode === "load-more" || value.mode === "infinite")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["numbering"],
        message: "Load more and infinite scroll need fresh numbering."
      });
    }
    if (value.origin && !/^https?:\/\/[^/\s]+$/.test(value.origin)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["origin"],
        message: "Use an origin with no path, such as https://www.example.com."
      });
    }
    const seen = new Set<string>();
    const bases = new Set<string>();
    for (const [index, entry] of value.groups.entries()) {
      if (seen.has(entry.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groups", index, "id"],
          message: "Duplicate list id."
        });
      }
      seen.add(entry.id);
      if (bases.has(entry.base)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groups", index, "base"],
          message: "Duplicate list base path."
        });
      }
      bases.add(entry.base);
      const token = entry.match === "section" ? "{section}" : entry.match === "tag" ? "{tag}" : "";
      if (token && !entry.base.includes(token)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groups", index, "base"],
          message: `A ${entry.match} list needs ${token} in its base path.`
        });
      }
      if (!token && /\{(section|tag)\}/.test(entry.base)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groups", index, "base"],
          message: "Only a section or tag list can use a token in its base path."
        });
      }
    }
  });

type Settings = z.output<typeof settingsSchema>;
type Group = Settings["groups"][number];

type Item = PageFacts & { time: number };

function parseTime(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: number;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) parsed = Date.parse(`${trimmed}T00:00:00Z`);
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(trimmed)) {
    parsed = Date.parse(`${trimmed}Z`);
  } else parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function datedItems(index: SiteIndex): Item[] {
  const items: Item[] = [];
  for (const page of index.pages) {
    const time = parseTime(page.date);
    if (time !== null) items.push({ ...page, time });
  }
  return items.sort((a, b) => a.time - b.time || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
}

type Bucket = { label: string; base: string; items: Item[] };

function bucketsFor(entry: Group, items: Item[]): Bucket[] {
  if (entry.match === "all") return [{ label: "", base: entry.base, items }];
  const token = entry.match === "section" ? "{section}" : "{tag}";
  const map = new Map<string, Bucket>();
  for (const item of items) {
    const labels = entry.match === "section" ? (item.section ? [item.section] : []) : item.tags;
    for (const label of labels) {
      const key = slugify(label);
      if (!key) continue;
      const found = map.get(key);
      if (found) {
        if (!found.items.includes(item)) found.items.push(item);
      } else map.set(key, { label, base: entry.base.replaceAll(token, key), items: [item] });
    }
  }
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, bucket]) => bucket);
}

type ListPage = {
  /** 0 is the landing page of a stable list. */
  number: number;
  items: Item[];
  prev: number | null;
  next: number | null;
};

/** Split a list into pages. */
export function paginate(
  sorted: readonly Item[],
  size: number,
  order: Settings["order"],
  numbering: Settings["numbering"]
): { pages: ListPage[]; total: number } {
  const display = (list: Item[]) => (order === "newest-first" ? [...list].reverse() : list);
  if (numbering === "fresh") {
    const ordered = order === "newest-first" ? [...sorted].reverse() : [...sorted];
    const total = Math.ceil(ordered.length / size);
    const pages: ListPage[] = [];
    for (let n = 1; n <= total; n += 1) {
      pages.push({
        number: n,
        items: ordered.slice((n - 1) * size, n * size),
        prev: n > 1 ? n - 1 : null,
        next: n < total ? n + 1 : null
      });
    }
    return { pages, total };
  }
  const total = Math.ceil(sorted.length / size);
  const pages: ListPage[] = [];
  for (let n = 1; n <= total; n += 1) {
    pages.push({
      number: n,
      items: display(sorted.slice((n - 1) * size, n * size)),
      prev: n > 1 ? n - 1 : null,
      next: n < total ? n + 1 : null
    });
  }
  if (total > 0) {
    pages.push({
      number: 0,
      items: display(sorted.slice(Math.max(0, sorted.length - size))),
      prev: total,
      next: null
    });
  }
  return { pages, total };
}

function rootless(base: string): string {
  return base === "/" ? "" : base;
}

/** The address a visitor uses for a page. */
export function pageHref(
  settings: Pick<Settings, "urlScheme" | "numbering">,
  base: string,
  number: number,
  size: number
): string {
  const root = rootless(base);
  const landing = settings.numbering === "fresh" ? number === 1 : number === 0;
  if (settings.urlScheme === "path") return landing ? `${root}/` : `${root}/page/${number}/`;
  if (landing) return root || "/";
  const key = settings.urlScheme === "offset" ? `offset=${(number - 1) * size}` : `page=${number}`;
  return `${root || "/"}?${key}`;
}

function pageFile(settings: Pick<Settings, "numbering">, base: string, number: number): string {
  const root = rootless(base).replace(/^\//, "");
  const landing = settings.numbering === "fresh" ? number === 1 : number === 0;
  if (landing) return root ? `${root}/index.html` : "index.html";
  return `${root ? `${root}/` : ""}page/${number}/index.html`;
}

function fragmentFile(base: string, number: number): string {
  const root = rootless(base).replace(/^\//, "");
  return `${root ? `${root}/` : ""}page/${number}/fragment.html`;
}

function fragmentHref(base: string, number: number): string {
  return `${rootless(base)}/page/${number}/fragment.html`;
}

const DEFAULT_TEMPLATE = (header: boolean, footer: boolean) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{{pageTitle}}</title>
</head>
<body>
${header ? '<!--#include virtual="/_inc/header.html" active="{{path}}" -->\n' : ""}<main>
<h1>{{title}}</h1>
<ul>
<!--#listing item -->
<li><a href="{{url}}">{{headline}}</a> <time datetime="{{date}}">{{date}}</time></li>
<!--#listing /item -->
</ul>
<!--#listing pager -->
</main>
${footer ? '<!--#include virtual="/_inc/footer.html" -->\n' : ""}</body>
</html>
`;

function replaceBlock(html: string, name: string, render: (inner: string) => string): string {
  const pattern = new RegExp(
    `<!--#listing\\s+${name}\\s*-->([\\s\\S]*?)<!--#listing\\s+/${name}\\s*-->`,
    "g"
  );
  return html.replace(pattern, (_whole, inner: string) => render(inner));
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([a-zA-Z]+)\}\}/g, (whole, key: string) => values[key] ?? whole);
}

/**
 * An item row can use the field-aware syntax too: `{{#if image}}`, `{{author}}`,
 * `{{image.alt}}`. `{{title}}` and `{{path}}` keep meaning the list's title and address.
 */
function fieldRow(inner: string, item: Item): string {
  const { title: _title, path: _path, ...context } = factsContext(item);
  return renderFields(inner, context, { lenient: true });
}

function itemValues(item: Item): Record<string, string> {
  const headline = escapeHtml(item.title);
  const description = escapeHtml(item.description);
  return {
    url: escapeHtml(item.url),
    headline,
    heading: headline,
    description,
    text: description,
    date: escapeHtml(item.date),
    section: escapeHtml(item.section),
    image: escapeHtml(item.image),
    keywords: escapeHtml(item.tags.join(", "))
  };
}

type PagerModel = {
  mode: Mode;
  current: number;
  total: number;
  prev: string | null;
  next: string | null;
  href(number: number): string;
  nextFragment: string | null;
};

function numberWindow(model: PagerModel, landing: boolean): Array<number | "gap"> {
  const here = landing ? model.total + 1 : model.current;
  const wanted = new Set<number>([1, model.total]);
  for (let n = here - 2; n <= here + 2; n += 1) if (n >= 1 && n <= model.total) wanted.add(n);
  const sorted = [...wanted].sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  for (const [i, n] of sorted.entries()) {
    const before = sorted[i - 1];
    if (before !== undefined && n - before > 1) out.push("gap");
    out.push(n);
  }
  return out;
}

function pagerHtml(model: PagerModel, numbering: Settings["numbering"]): string {
  if (model.total <= 1 && model.mode !== "infinite" && model.mode !== "load-more") return "";
  if (model.mode === "load-more" || model.mode === "infinite") {
    if (!model.next || !model.nextFragment) return "";
    return `<nav class="pager pager-more" aria-label="More">\n<a class="load-more" rel="next" href="${escapeHtml(model.next)}" data-load-more data-mode="${model.mode}" data-fragment="${escapeHtml(model.nextFragment)}">Load more</a>\n</nav>`;
  }
  const parts: string[] = [];
  if (model.prev) parts.push(`<a rel="prev" href="${escapeHtml(model.prev)}">Previous</a>`);
  if (model.mode === "numbered") {
    const landing = numbering === "stable" && model.current === 0;
    for (const entry of numberWindow(model, landing)) {
      if (entry === "gap") parts.push('<span class="gap" aria-hidden="true">…</span>');
      else if (entry === model.current) parts.push(`<span aria-current="page">${entry}</span>`);
      else
        parts.push(
          `<a href="${escapeHtml(model.href(entry))}" aria-label="Page ${entry}">${entry}</a>`
        );
    }
  }
  if (model.next) parts.push(`<a rel="next" href="${escapeHtml(model.next)}">Next</a>`);
  if (parts.length === 0) return "";
  return `<nav class="pager" aria-label="Pagination">\n${parts.join("\n")}\n</nav>`;
}

function insertBefore(html: string, closing: RegExp, text: string): string | null {
  const matches = [...html.matchAll(closing)];
  const last = matches[matches.length - 1];
  if (!last || last.index === undefined) return null;
  return `${html.slice(0, last.index)}${text}\n${html.slice(last.index)}`;
}

type RenderInput = {
  template: string;
  title: string;
  pageTitle: string;
  active: string;
  page: number;
  pages: number;
  prev: string;
  next: string;
  items: Item[];
  pager: string;
  head: string;
  more: boolean;
};

function render(input: RenderInput): string {
  const shell: Record<string, string> = {
    title: escapeHtml(input.title),
    pageTitle: escapeHtml(input.pageTitle),
    path: escapeHtml(input.active),
    page: String(input.page),
    pages: String(input.pages),
    prev: escapeHtml(input.prev),
    next: escapeHtml(input.next)
  };
  let html = replaceBlock(input.template, "item", (inner) => {
    const rows = input.items
      .map((item) => fill(fieldRow(inner, item), { ...shell, ...itemValues(item) }))
      .join("");
    return input.more ? `${rows}<template data-listing-end></template>` : rows;
  });
  const hasPrevNext = /<!--#listing\s+(prev|next)\s*-->/.test(html);
  html = replaceBlock(html, "prev", (inner) => (input.prev ? fill(inner, shell) : ""));
  html = replaceBlock(html, "next", (inner) => (input.next ? fill(inner, shell) : ""));
  if (/<!--#listing\s+pager\s*-->/.test(html)) {
    html = html.replace(/<!--#listing\s+pager\s*-->/g, () => input.pager);
  } else if (!hasPrevNext && input.pager) {
    html =
      insertBefore(html, /<\/main\s*>/gi, input.pager) ??
      insertBefore(html, /<\/body\s*>/gi, input.pager) ??
      `${html}\n${input.pager}\n`;
  }
  if (input.head) html = insertBefore(html, /<\/head\s*>/gi, input.head) ?? html;
  return fill(html, shell);
}

function absolute(origin: string, href: string): string {
  return origin ? `${origin}${href.startsWith("/") ? href : `/${href}`}` : href;
}

function withoutPaginationLinks(html: string): string {
  return html.replace(/<link\b[^>]*>/gi, (tag) => {
    const match = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const rel = match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
    return rel.split(/\s+/).some((value) => /^(?:canonical|prev|next)$/i.test(value)) ? "" : tag;
  });
}

function generateFiles(
  settings: Settings,
  index: SiteIndex,
  readFile: (path: string) => string | null
): GeneratedFile[] {
  if (readFile(LEGACY_LISTINGS) !== null) return [];
  const items = datedItems(index);
  if (items.length === 0) return [];
  let template = readFile(settings.template);
  if (template === null || !/<!--#listing\s+item\s*-->/.test(template)) {
    template = DEFAULT_TEMPLATE(
      readFile("_inc/header.html") !== null,
      readFile("_inc/footer.html") !== null
    );
  }
  const pageTemplate = withoutPaginationLinks(template);
  const files: GeneratedFile[] = [];
  const claimed = new Map<string, string>();
  const put = (path: string, body: string, owner: string) => {
    const previous = claimed.get(path);
    if (previous) throw new Error(`The lists "${previous}" and "${owner}" both write ${path}.`);
    claimed.set(path, owner);
    files.push({
      path,
      body,
      replaces: !path.endsWith("fragment.html"),
      contentType: path.endsWith(".html") ? "text/html; charset=utf-8" : undefined
    });
  };
  const more = settings.mode === "load-more" || settings.mode === "infinite";
  for (const entry of settings.groups) {
    const size = entry.pageSize ?? settings.pageSize;
    for (const bucket of bucketsFor(entry, items)) {
      const { pages, total } = paginate(bucket.items, size, settings.order, settings.numbering);
      if (pages.length === 0) continue;
      const title = entry.title
        ? entry.title.replaceAll("{section}", bucket.label).replaceAll("{tag}", bucket.label)
        : bucket.label;
      const href = (n: number) => pageHref(settings, bucket.base, n, size);
      const baseHref = pageHref(
        settings,
        bucket.base,
        settings.numbering === "fresh" ? 1 : 0,
        size
      );
      for (const page of pages) {
        const self = href(page.number);
        const prevHref = page.prev === null ? null : href(page.prev);
        const nextHref = page.next === null ? null : href(page.next);
        const model: PagerModel = {
          mode: settings.mode,
          current: page.number,
          total,
          prev: prevHref,
          next: nextHref,
          href,
          nextFragment: page.next === null ? null : fragmentHref(bucket.base, page.next)
        };
        const head: string[] = [];
        const canonical = settings.canonical === "base" ? baseHref : self;
        head.push(
          `<link rel="canonical" href="${escapeHtml(absolute(settings.origin, canonical))}">`
        );
        if (prevHref)
          head.push(`<link rel="prev" href="${escapeHtml(absolute(settings.origin, prevHref))}">`);
        if (nextHref)
          head.push(`<link rel="next" href="${escapeHtml(absolute(settings.origin, nextHref))}">`);
        const shown = page.number === 0 ? 1 : page.number;
        const html = render({
          template: pageTemplate,
          title,
          pageTitle: shown > 1 ? `${title}, page ${shown}` : title,
          active: bucket.base,
          page: shown,
          pages: total,
          prev: prevHref ?? "",
          next: nextHref ?? "",
          items: page.items,
          pager: pagerHtml(model, settings.numbering),
          head: head.join("\n"),
          more
        });
        put(pageFile(settings, bucket.base, page.number), html, `${entry.id} page ${shown}`);
        if (more && page.number >= 2) {
          const body = rowsOnly(template, page.items, title, bucket.base);
          const tail =
            page.next === null
              ? ""
              : `<template data-listing-next data-fragment="${escapeHtml(fragmentHref(bucket.base, page.next))}" data-href="${escapeHtml(href(page.next))}"></template>`;
          put(
            fragmentFile(bucket.base, page.number),
            `${body}${tail}`,
            `${entry.id} fragment ${page.number}`
          );
        }
      }
    }
  }
  return files;
}

/** One query-string rewrite per list that has more than one page. */
function edgeRules(settings: Settings, index: SiteIndex): EdgeRule[] {
  if (settings.urlScheme === "path") return [];
  const items = datedItems(index);
  const rules: EdgeRule[] = [];
  for (const entry of settings.groups) {
    const size = entry.pageSize ?? settings.pageSize;
    for (const bucket of bucketsFor(entry, items)) {
      if (bucket.items.length <= size) continue;
      rules.push({
        kind: "query-rewrite",
        path: rootless(bucket.base) || "/",
        param: settings.urlScheme === "offset" ? "offset" : "page",
        mode: settings.urlScheme === "offset" ? "offset" : "page",
        ...(settings.urlScheme === "offset" ? { size } : {}),
        to: `${rootless(bucket.base)}/page/{n}/`
      });
    }
  }
  return rules;
}

function rowsOnly(template: string, items: Item[], title: string, base: string): string {
  const match = /<!--#listing\s+item\s*-->([\s\S]*?)<!--#listing\s+\/item\s*-->/.exec(template);
  const inner = match?.[1] ?? "";
  return items
    .map((item) =>
      fill(fieldRow(inner, item), {
        ...itemValues(item),
        title: escapeHtml(title),
        path: escapeHtml(base)
      })
    )
    .join("");
}

const LOAD_MORE_MODULE = `export default function () {
  var link = document.querySelector("[data-load-more]");
  if (!link) return;
  var infinite = link.getAttribute("data-mode") === "infinite";
  var busy = false;
  function load() {
    var url = link.getAttribute("data-fragment");
    var end = document.querySelector("template[data-listing-end]");
    if (busy || !url || !end) return;
    busy = true;
    fetch(url, { credentials: "omit" })
      .then(function (response) { if (!response.ok) throw new Error("fragment"); return response.text(); })
      .then(function (html) {
        var box = document.createElement("div");
        box.innerHTML = html;
        var next = box.querySelector("template[data-listing-next]");
        if (next) next.remove();
        while (box.firstChild) end.parentNode.insertBefore(box.firstChild, end);
        if (next) {
          link.setAttribute("data-fragment", next.getAttribute("data-fragment"));
          link.setAttribute("href", next.getAttribute("data-href"));
        } else {
          if (observer) observer.disconnect();
          link.remove();
        }
        busy = false;
      })
      .catch(function () { busy = false; });
  }
  link.addEventListener("click", function (event) { event.preventDefault(); load(); });
  var observer = null;
  if (infinite && "IntersectionObserver" in window) {
    observer = new IntersectionObserver(function (entries) {
      if (entries.some(function (entry) { return entry.isIntersecting; })) load();
    }, { rootMargin: "400px" });
    observer.observe(link);
  }
}
`;

type Inferred = {
  mode?: Mode;
  scheme?: Scheme;
  size?: number;
  /** The list's address, from where the pager links point. */
  base?: string;
  evidence: string;
};

/** The list a pager link belongs to: its path without the page number. */
function listBase(href: string, pageUrl: string): string | null {
  let path: string;
  try {
    path = new URL(href, `https://page.invalid${pageUrl}`).pathname;
  } catch {
    return null;
  }
  const stripped = path.replace(/\/page\/\d+\/?$/i, "").replace(/\/+$/, "");
  return stripped === "" ? "/" : stripped;
}

/** What a page's pager says about the list it belongs to. Null when there is no pager. */
export function inferPager(html: string, pageUrl = "/"): Inferred | null {
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((match) => {
    const attrs = match[1] ?? "";
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    return {
      href: href?.[1] ?? href?.[2] ?? "",
      rel: /\brel\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase() ?? "",
      text: (match[2] ?? "")
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim()
    };
  });
  const pagerHrefs = anchors.filter((anchor) =>
    /\/page\/\d+|[?&](?:offset|page|paged)=\d+/i.test(anchor.href)
  );
  const links = [...html.matchAll(/<link\b[^>]*\brel\s*=\s*["'](next|prev)["'][^>]*>/gi)].length;
  const relAnchors = anchors.filter(
    (anchor) => anchor.rel === "next" || anchor.rel === "prev"
  ).length;
  const stepWords = anchors.filter((anchor) =>
    /^(next|previous|prev|older|newer)\b/i.test(anchor.text)
  ).length;
  let mode: Mode | undefined;
  if (/infinite[-_ ]?scroll|data-infinite/i.test(html)) mode = "infinite";
  else if (/<(?:a|button)\b[^>]*>\s*(?:load|show|view)\s+more\b/i.test(html)) mode = "load-more";
  else if (pagerHrefs.filter((anchor) => /^\d+$/.test(anchor.text)).length >= 2) mode = "numbered";
  else if (links + relAnchors + stepWords > 0 || pagerHrefs.length > 0) mode = "prev-next";
  let scheme: Scheme | undefined;
  const joined = pagerHrefs.map((anchor) => anchor.href).join(" ");
  if (/\/page\/\d+/i.test(joined)) scheme = "path";
  else if (/[?&]offset=\d+/i.test(joined)) scheme = "offset";
  else if (/[?&](?:page|paged)=\d+/i.test(joined)) scheme = "page";
  const offsets = [...joined.matchAll(/[?&]offset=(\d+)/gi)]
    .map((match) => Number(match[1]))
    .filter((n) => n > 0);
  const distinctOffsets = [...new Set(offsets)];
  const gcd = (left: number, right: number): number =>
    right === 0 ? left : gcd(right, left % right);
  const size =
    distinctOffsets.length > 1
      ? distinctOffsets.reduce((result, offset) => gcd(result, offset))
      : undefined;
  const bases = new Map<string, number>();
  for (const anchor of pagerHrefs) {
    const found = listBase(anchor.href, pageUrl);
    if (found) bases.set(found, (bases.get(found) ?? 0) + 1);
  }
  const base = [...bases.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!mode && !scheme) return null;
  return {
    ...(base ? { base } : {}),
    ...(mode ? { mode } : {}),
    ...(scheme ? { scheme } : {}),
    ...(size && size <= 200 ? { size } : {}),
    evidence: `A ${mode ?? "page"} pager${scheme ? ` with ${scheme} URLs` : ""}.`
  };
}

function headingOf(html: string): string {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return match
    ? decodeEntities((match[1] ?? "").replace(/<[^>]*>/g, ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80)
    : "";
}

type DiscoveredGroup = { id: string; title: string; match: "all"; base: string };

/**
 * A list an importer measured on the crawled site, in the importer's own
 * terms. The plugin turns it into its settings, so the importer needs no
 * knowledge of this plugin's schema.
 */
export type MeasuredList = {
  match: "all" | "section" | "tag";
  /** Where the list lives, with its token for a section or tag list: `/sections/{section}`. */
  base: string;
  title: string;
  pageSize: number;
  /** The order the crawled pages ran in: page 1 the newest, or page 1 the oldest. */
  order: "newest-first" | "oldest-first";
  /** The query parameter the crawled list numbered its pages with, or null for path addresses. */
  query: "page" | "offset" | null;
};

export type MeasuredSettings = {
  settings: {
    pageSize: number;
    numbering: Settings["numbering"];
    urlScheme: Scheme;
    groups: Array<{
      id: string;
      title: string;
      match: Group["match"];
      base: string;
      pageSize: number;
    }>;
  };
  /**
   * Per list: true when the plugin numbers it the way the crawl did, so a crawled
   * page number is the same page here. A list that was numbered the other way
   * cannot keep its page numbers, and its old pages belong at the landing page.
   */
  conforms: boolean[];
};

/**
 * The settings that reproduce measured lists. The first list sets the style
 * for the site: numbering and address scheme are site-wide, page size is per
 * list. Newest-first crawled pages keep their numbers with fresh numbering. A
 * list that ran oldest-first is stable, whose pages also keep their numbers,
 * and stable lists use path addresses. Returns null when the lists do not make
 * valid settings.
 */
export function measuredListSettings(lists: readonly MeasuredList[]): MeasuredSettings | null {
  const lead = lists[0];
  if (!lead) return null;
  const numbering: Settings["numbering"] = lead.order === "oldest-first" ? "stable" : "fresh";
  const urlScheme: Scheme = numbering === "stable" ? "path" : (lead.query ?? "path");
  const used = new Set<string>();
  const groups = lists.map((list) => {
    const root =
      list.match === "section"
        ? "section"
        : list.match === "tag"
          ? "tag"
          : slugify(list.base) || "all";
    let id = root;
    for (let n = 2; used.has(id); n += 1) id = `${root}-${n}`;
    used.add(id);
    return {
      id,
      title: list.title,
      match: list.match,
      base: list.base,
      pageSize: list.pageSize
    };
  });
  const settings = { pageSize: lead.pageSize, numbering, urlScheme, groups };
  if (!settingsSchema.safeParse(settings).success) return null;
  return {
    settings,
    conforms: lists.map((list) => (list.order === "oldest-first") === (numbering === "stable"))
  };
}

function mostCommon<T extends string | number>(
  claims: Claim[],
  pick: (claim: Claim) => T | undefined
): T | undefined {
  const counts = new Map<T, number>();
  for (const claim of claims) {
    const value = pick(claim);
    if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + claim.confidence);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export const paginationPlugin = registerPlugin({
  id: PAGINATION_PLUGIN_ID,
  label: "Pagination",
  description:
    "Dated pages as paged lists: numbered, previous and next, load more, or infinite scroll, at /page/2 or ?offset= addresses.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Choose how lists of dated pages are split into pages, and where each list lives."
    },
    claimedPaths: ({ settings, readFile }) => {
      if (readFile(LEGACY_LISTINGS) !== null) return [];
      const value = settings as Settings;
      return value.groups.flatMap((entry) => {
        const root = rootless(entry.base).replace(/^\//, "");
        return [
          root ? `${root}/index.html` : "index.html",
          `${root ? `${root}/` : ""}page/{n}/index.html`,
          ...(value.mode === "load-more" || value.mode === "infinite"
            ? [`${root ? `${root}/` : ""}page/{n}/fragment.html`]
            : [])
        ];
      });
    },
    generate: ({ settings, index, readFile }) =>
      generateFiles(settings as Settings, index, readFile),
    edge: ({ settings, index, readFile }) =>
      readFile(LEGACY_LISTINGS) !== null ? [] : edgeRules(settings as Settings, index),
    client: ({ settings }): ClientModule[] => {
      const mode = (settings as Settings).mode;
      return mode === "load-more" || mode === "infinite"
        ? [{ id: "load-more", source: LOAD_MORE_MODULE, consent: "necessary", when: "load" }]
        : [];
    },
    discover(page) {
      const claims: DiscoverClaim[] = [];
      const facts = extractPageFacts(page.path, page.html);
      if (parseTime(facts.date) !== null) {
        claims.push({
          confidence: 0.6,
          region: null,
          label: "dated-page",
          config: {},
          evidence: `${page.path} is dated ${facts.date}.`
        });
        if (facts.section) {
          claims.push({
            confidence: 0.6,
            region: null,
            label: "section",
            config: {},
            evidence: `${page.path} is in the section "${facts.section}".`
          });
        }
        if (facts.tags.length > 0) {
          claims.push({
            confidence: 0.6,
            region: null,
            label: "tags",
            config: {},
            evidence: `${page.path} has the tags ${facts.tags.join(", ")}.`
          });
        }
      }
      const pager = inferPager(page.html, publicUrl(page.path));
      if (pager) {
        claims.push({
          confidence: 0.7,
          region: null,
          label: "pager",
          config: {
            ...(pager.mode ? { mode: pager.mode } : {}),
            ...(pager.scheme ? { urlScheme: pager.scheme } : {}),
            ...(pager.size ? { pageSize: pager.size } : {}),
            ...(pager.base && /^\/[^?#]*$/.test(pager.base) && !pager.base.includes("//")
              ? {
                  groups: [
                    {
                      id: slugify(pager.base) || "list",
                      title: headingOf(page.html),
                      match: "all",
                      base: pager.base
                    }
                  ]
                }
              : {})
          },
          evidence: `${pager.evidence} (${page.path})`
        });
      }
      for (const area of findAreas(page.html, LIST_AREAS)) {
        claims.push({
          confidence: 0.6,
          region: area.region,
          label: "list-area",
          config: {},
          evidence: `A list of links the importer left in ${page.path} (${area.id}).`
        });
      }
      return claims;
    },
    importHints(claims) {
      const dated = claims.filter((claim) => claim.label === "dated-page");
      if (dated.length < 2) return null;
      const pagers = claims.filter((claim) => claim.label === "pager");
      const mode = mostCommon(pagers, (claim) => claim.config?.mode as Mode | undefined);
      const urlScheme = mostCommon(
        pagers,
        (claim) => claim.config?.urlScheme as Scheme | undefined
      );
      const pageSize = mostCommon(pagers, (claim) => claim.config?.pageSize as number | undefined);
      const groups = new Map<string, DiscoveredGroup>();
      for (const claim of pagers) {
        for (const entry of (claim.config?.groups as DiscoveredGroup[] | undefined) ?? []) {
          if (!groups.has(entry.base) && groups.size < 20) groups.set(entry.base, entry);
        }
      }
      const used = new Set<string>();
      const lists: Group[] = [...groups.values()].map((entry) => {
        let id = entry.id;
        for (let n = 2; used.has(id); n += 1) id = `${entry.id}-${n}`;
        used.add(id);
        return { ...entry, id };
      });
      const starter = settingsSchema.parse({}).groups;
      const sectioned = claims.filter((claim) => claim.label === "section").length >= 2;
      const tagged = claims.filter((claim) => claim.label === "tags").length >= 2;
      const bases = new Set(lists.map((entry) => entry.base));
      for (const entry of starter) {
        const wanted =
          entry.match === "all"
            ? lists.length === 0
            : entry.match === "section"
              ? sectioned
              : tagged;
        if (!wanted || bases.has(entry.base) || used.has(entry.id)) continue;
        lists.push(entry);
        bases.add(entry.base);
        used.add(entry.id);
      }
      return {
        enabled: true,
        settings: {
          ...(mode ? { mode } : {}),
          ...(urlScheme ? { urlScheme } : {}),
          ...(pageSize ? { pageSize } : {}),
          ...(lists.length > 0 ? { groups: lists } : {})
        }
      };
    },
    agentTools: () => [
      {
        name: "set_pagination",
        description:
          "Change how lists are paged. Any of mode (numbered, prev-next, load-more, infinite), pageSize, order, urlScheme (path, offset, page), canonical (self, base).",
        input: {
          type: "object",
          properties: {
            mode: { type: "string", enum: [...MODES] },
            pageSize: { type: "integer" },
            order: { type: "string", enum: ["newest-first", "oldest-first"] },
            urlScheme: { type: "string", enum: [...SCHEMES] },
            canonical: { type: "string", enum: ["self", "base"] }
          },
          additionalProperties: false
        },
        run: ({ input, settings, setSettings }) => {
          const patch = (input ?? {}) as Record<string, unknown>;
          setSettings({ ...(settings as Record<string, unknown>), ...patch });
          return { body: { ok: true, changed: Object.keys(patch) } };
        }
      }
    ],
    skills: () => [
      {
        slug: "pagination",
        name: "Pagination",
        description: "How lists of dated pages are paged on this site.",
        body: [
          "# Pagination",
          "",
          "- Lists of dated pages are built from `.flagstage/plugins.json`, not from page files. Use the Pagination tool to change page size, mode, order, or address style.",
          "- A list page uses `_templates/listing.html`. `<!--#listing item -->` repeats one item, and `<!--#listing pager -->` is where the pager goes.",
          "- Do not edit generated list pages. They are rebuilt on every publish."
        ].join("\n")
      }
    ]
  }
});
