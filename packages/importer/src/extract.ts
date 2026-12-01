import { createHash } from "node:crypto";

import { cutRange } from "./spans";
import type { CapturedFile, FidelityItem, FidelityReport, ImportResult } from "./types";

/**
 * Pulls exact shared blocks out of imported pages and into `/_inc/`.
 *
 * Runs after every importer. Detection is deterministic: fingerprint each
 * top-level block, strip current-page nav markers, and extract a block only
 * when that normalized string is byte-for-byte the same on more than half
 * the pages. The page is edited by splicing the original span with an include
 * directive. The rest of the document is not parsed back into HTML.
 *
 * Near-duplicates and drifted copies stay inline and are added to
 * `report.uncertain`. A miss is a missed include. The page still builds.
 *
 * Regions are grouped by a SHA-256 of their normalized text, so the text of
 * every region of every page is not held at once. A page is decoded again
 * where a region's text is needed: to write an extracted block, to name it,
 * or to compare a copy left inline with the blocks that were extracted.
 *
 * Head tags are not blocks of their own. The tags that are the same on more
 * than half of the pages are written once, in `_inc/site-head.html`, and each
 * page has one directive in place of its first such tag. A page's own title,
 * description, canonical link, robots tag, and matching Open Graph and Twitter
 * tags are never moved, so the SEO step still sees and fills them per page.
 *
 * `active` on the directive is the href that carried the current-page marker.
 * `@flagstage/sitebuild` puts `class="active" aria-current="page"` back on
 * the first `<a href="...">` in that form. Other marker spellings are removed
 * so the copies match, and sitebuild does not restore those spellings.
 */

const MAX_DEPTH = 3;
const MIN_TEXT = 20;
const MIN_LINKS = 3;
/** Token overlap from the shared-region experiment. At or above this, a copy is near-duplicate rather than a different block. */
const SIMILAR = 0.6;

const SITE_HEAD = "site-head";
const SITE_HEAD_PATH = `_inc/${SITE_HEAD}.html`;
const SITE_HEAD_VIRTUAL = `/${SITE_HEAD_PATH}`;

/** Head tags that say something about one page, so each page keeps its own. */
const PAGE_META = new Set([
  "description",
  "robots",
  "googlebot",
  "og:title",
  "og:description",
  "og:url",
  "twitter:title",
  "twitter:description"
]);

const STATE_CLASS = new Set(["active", "current", "selected", "is-active", "is-current", "open"]);
const CURRENT_CLASS = new Set(["active", "current", "selected", "is-active", "is-current"]);
const CHROME_TAG = new Set(["header", "footer", "nav", "aside"]);
const CHROME_CLASS = /alert|banner|cookie|newsletter|sidebar/i;
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr"
]);
const RAW = new Set(["script", "style", "textarea", "title"]);

interface Attr {
  name: string;
  value: string;
  quote: '"' | "'" | "";
  start: number;
  end: number;
}

interface Tag {
  kind: "open" | "close" | "comment" | "other";
  name: string;
  start: number;
  end: number;
  attrs: Attr[];
  selfClosing: boolean;
}

interface Node {
  tag: string;
  start: number;
  end: number;
  classFirst: string;
  id: string;
  role: string;
  /**
   * A `meta`'s lowercase `property` or `name` (`charset`, or `http-equiv:` and
   * its value, when it has neither), or a `link`'s lowercase `rel`.
   */
  meta: string;
  parent: number;
  closed: boolean;
  links: number;
  textLen: number;
  parts: string[];
}

interface Region {
  page: number;
  path: string;
  start: number;
  end: number;
  slot: string;
  /**
   * SHA-256 of the normalized region text. Regions are compared and grouped by
   * this key, so the text of every region of every page is not kept at once.
   * The text is read back from the page for the few blocks that need it.
   */
  key: string;
  active?: string;
  tag: string;
  classFirst: string;
  id: string;
  role: string;
  meta: string;
  kept: boolean;
  covered: boolean;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

interface HtmlPage {
  index: number;
  path: string;
}

interface NamedBlock {
  key: string;
  /** The block's normalized text, which is the body of its include file. */
  exact: string;
  virtual: string;
  path: string;
}

/** Reads a page's HTML back from its file, keeping the last one read. */
type ReadHtml = (index: number) => string;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function extractSharedBlocks(result: ImportResult): ImportResult {
  const prior = result.report.uncertain ?? [];
  const pages: HtmlPage[] = [];
  const regions: Region[] = [];
  const headRegions: Region[] = [];
  const slots = new Map<string, string>();
  result.pages.forEach((file, index) => {
    if (!isHtmlPage(file)) return;
    let html: string;
    try {
      html = decoder.decode(file.body);
    } catch {
      // Leave a page that is not UTF-8 inline.
      return;
    }
    const page: HtmlPage = { index, path: file.path };
    pages.push(page);
    let nodes: Node[];
    try {
      nodes = scan(html);
    } catch {
      return;
    }
    const body = nodes.findIndex((node) => node.tag === "body");
    const head = nodes.findIndex((node) => node.tag === "head");
    collect(page, html, nodes, body, "body", regions, slots);
    collect(page, html, nodes, head, "head", headRegions, slots);
  });
  if (pages.length < 2) return finish(result, result.pages, dedupe(prior));
  const readHtml = htmlReader(result.pages);

  const total = pages.length;
  const pagesByKey = new Map<string, Set<number>>();
  for (const region of regions) {
    let set = pagesByKey.get(region.key);
    if (!set) {
      set = new Set();
      pagesByKey.set(region.key, set);
    }
    set.add(region.page);
  }
  const extractable = new Set<string>();
  for (const [key, set] of pagesByKey) {
    if (isMajority(set.size, total)) extractable.add(key);
  }
  pagesByKey.clear();

  const byPage = new Map<number, Region[]>();
  for (const region of regions) {
    const list = byPage.get(region.page);
    if (list) list.push(region);
    else byPage.set(region.page, [region]);
  }

  const kept: Region[] = [];
  for (const list of byPage.values()) {
    const chosen = chooseKept(list, extractable);
    const chosenSet = new Set(chosen);
    for (const region of chosen) {
      region.kept = true;
      kept.push(region);
    }
    for (const region of list) {
      if (chosenSet.has(region)) continue;
      region.covered = chosen.some((outer) => contains(outer, region));
    }
  }

  const head = sharedHead(headRegions, total);
  const textOf = (region: Region): string =>
    normalizeRegion(readHtml(region.page), region.start, region.end).text;
  const names = nameBlocks(kept, new Set([SITE_HEAD]), textOf);
  const headText = head ? firstTexts(headRegions, head.keys, textOf) : new Map<string, string>();
  const headByPage = byPageOf(headRegions);
  const sharedHeadKeys = new Set(head?.keys ?? []);
  const rewritten = new Map<number, Uint8Array>();
  for (const page of pages) {
    const own = (byPage.get(page.index) ?? []).filter(
      (region) => region.kept && names.has(region.key)
    );
    const headOwn = (headByPage.get(page.index) ?? []).filter((region) =>
      sharedHeadKeys.has(region.key)
    );
    if (own.length === 0 && headOwn.length === 0) continue;
    const html = readHtml(page.index);
    const edits: Edit[] = [];
    for (const region of own) {
      if (region.start < 0 || region.end > html.length || region.start >= region.end) continue;
      const named = names.get(region.key);
      if (!named) continue;
      edits.push({
        start: region.start,
        end: region.end,
        text: includeDirective(named.virtual, region.active)
      });
    }
    edits.push(...headEdits(html, headOwn));
    if (edits.length === 0) continue;
    let rewrittenHtml = html;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      rewrittenHtml =
        rewrittenHtml.slice(0, edit.start) + edit.text + rewrittenHtml.slice(edit.end);
    }
    rewritten.set(page.index, encoder.encode(rewrittenHtml));
  }

  const includePaths = new Set<string>();
  const includes: CapturedFile[] = [];
  for (const named of names.values()) {
    if (includePaths.has(named.path)) continue;
    includePaths.add(named.path);
    includes.push({
      path: named.path,
      body: encoder.encode(named.exact),
      contentType: "text/html; charset=utf-8"
    });
  }
  if (head) {
    includePaths.add(SITE_HEAD_PATH);
    includes.push({
      path: SITE_HEAD_PATH,
      body: encoder.encode(head.keys.map((key) => headText.get(key) ?? "").join("\n")),
      contentType: "text/html; charset=utf-8"
    });
  }
  includes.sort((a, b) => a.path.localeCompare(b.path));

  const pageFiles = result.pages.flatMap((file, index) => {
    if (includePaths.has(file.path)) return [];
    const body = rewritten.get(index);
    if (body === undefined) return [file];
    return [{ ...file, body }];
  });

  const uncertain = dedupe([...prior, ...uncertainItems(regions, names, total, textOf)]);
  return finish(result, [...pageFiles, ...includes], uncertain);
}

function finish(
  result: ImportResult,
  pages: CapturedFile[],
  uncertain: FidelityItem[]
): ImportResult {
  const report: FidelityReport = { ...result.report, uncertain };
  return { ...result, pages, report };
}

function htmlReader(files: CapturedFile[]): ReadHtml {
  let last = -1;
  let html = "";
  return (index) => {
    if (index !== last) {
      html = decoder.decode(files[index]?.body ?? new Uint8Array());
      last = index;
    }
    return html;
  };
}

function isHtmlPage(file: CapturedFile): boolean {
  const parts = file.path.split("/");
  if (parts.includes("_inc") || parts.includes("_templates") || parts.includes(".flagstage")) {
    return false;
  }
  if (file.contentType.toLowerCase().includes("html")) return true;
  return file.path.endsWith(".html") || file.path.endsWith(".htm");
}

function isMajority(count: number, total: number): boolean {
  return total >= 2 && count * 2 > total;
}

function contains(outer: Region, inner: Region): boolean {
  return (
    outer.start <= inner.start &&
    outer.end >= inner.end &&
    (outer.start < inner.start || outer.end > inner.end)
  );
}

function chooseKept(list: Region[], extractable: Set<string>): Region[] {
  const candidates = list.filter((region) => extractable.has(region.key));
  const outer = candidates.filter(
    (region) => !candidates.some((other) => other !== region && contains(other, region))
  );
  outer.sort((a, b) => a.start - b.start || b.end - a.end);
  const disjoint: Region[] = [];
  let end = -1;
  for (const region of outer) {
    if (region.start < end) continue;
    disjoint.push(region);
    end = region.end;
  }
  return disjoint;
}

function nameBlocks(
  kept: Region[],
  reserved: ReadonlySet<string>,
  textOf: (region: Region) => string
): Map<string, NamedBlock> {
  const groups: Array<{ region: Region; exact: string }> = [];
  const seen = new Set<string>();
  for (const region of kept) {
    if (seen.has(region.key)) continue;
    seen.add(region.key);
    groups.push({ region, exact: textOf(region) });
  }
  groups.sort(
    (a, b) => a.region.slot.localeCompare(b.region.slot) || a.exact.localeCompare(b.exact)
  );
  const used = new Set<string>(reserved);
  const names = new Map<string, NamedBlock>();
  let unnamed = 0;
  for (const group of groups) {
    const base =
      semanticBase({ ...group.region, exact: group.exact }) ??
      nextSection(used, () => (unnamed += 1));
    let name = base;
    let n = 2;
    while (used.has(name)) {
      name = `${base}-${n}`;
      n += 1;
    }
    used.add(name);
    const file = `_inc/${name}.html`;
    names.set(group.region.key, {
      key: group.region.key,
      exact: group.exact,
      path: file,
      virtual: `/${file}`
    });
  }
  return names;
}

/** `section-N` for a block with nothing to call it by. N skips names that are taken. */
function nextSection(used: ReadonlySet<string>, count: () => number): string {
  let name = `section-${count()}`;
  while (used.has(name)) name = `section-${count()}`;
  return name;
}

const LANDMARK_TAG = new Set(["header", "footer", "nav"]);

const LANDMARK_ROLE = new Map([
  ["banner", "header"],
  ["contentinfo", "footer"],
  ["navigation", "nav"]
]);

/**
 * What a shared body block is called, best clue first: its landmark element or
 * role, a class that says what it is, its `id`, then the first heading in it.
 * Null when it has none, and the caller numbers it.
 */
function semanticBase(
  region: Pick<Region, "tag" | "classFirst" | "id" | "role"> & { exact: string }
): string | null {
  const cls = region.classFirst.toLowerCase();
  if (LANDMARK_TAG.has(region.tag)) return region.tag;
  const landmark = LANDMARK_ROLE.get(region.role);
  if (landmark) return landmark;
  if (cls.includes("header") || cls.includes("masthead")) return "header";
  if (cls.includes("footer")) return "footer";
  if (cls.includes("nav")) return "nav";
  if (cls.includes("newsletter")) return "newsletter";
  if (cls.includes("cookie")) return "cookie";
  if (cls.includes("alert") || cls.includes("banner")) return "alert";
  if (cls.includes("sidebar") || region.tag === "aside" || region.role === "complementary") {
    return "sidebar";
  }
  if (region.tag === "main" || region.role === "main") return "main";
  if (region.role === "search") return "search";
  const id = usableId(region.id);
  if (id) return id;
  return slug(firstHeading(region.exact)).split("-").slice(0, 5).join("-") || null;
}

/** An `id` a person would recognize. A generated one, with a long number or hash in it, says nothing. */
function usableId(id: string): string {
  const name = slug(id);
  if (name.length < 2 || /\d{4,}|[a-f0-9]{8,}/.test(name)) return "";
  return name;
}

function firstHeading(html: string): string {
  const match = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/i.exec(html);
  return (match?.[2] ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z0-9#]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function includeDirective(virtual: string, active: string | undefined): string {
  if (active && active.length > 0 && !/[\s"'<>]/.test(active) && !active.includes("--")) {
    return `<!--#include virtual="${virtual}" active="${active}" -->`;
  }
  return `<!--#include virtual="${virtual}" -->`;
}

function uncertainItems(
  regions: Region[],
  names: Map<string, NamedBlock>,
  total: number,
  textOf: (region: Region) => string
): FidelityItem[] {
  const bySlot = new Map<string, Region[]>();
  for (const region of regions) {
    const list = bySlot.get(region.slot);
    if (list) list.push(region);
    else bySlot.set(region.slot, [region]);
  }
  const items: FidelityItem[] = [];
  const described = new Map<string, { canon: string; tokens: Set<string> }>();
  const factsOfText = (exact: string) => ({ canon: canonical(exact), tokens: tokenSet(exact) });
  // Only the extracted blocks are described once for the whole run. Any other
  // region is described, compared, and dropped, since most are unique to a page.
  const keptFacts = (region: Region) => {
    let found = described.get(region.key);
    if (!found) {
      found = factsOfText(names.get(region.key)?.exact ?? textOf(region));
      described.set(region.key, found);
    }
    return found;
  };

  // Each slot is planned from the extracted blocks, or from its most common
  // copy, which takes at most one page read. Reading the text of every other
  // region comes after, in one pass over the pages in order, so each page is
  // decoded once however many slots it has. The items are then written slot by
  // slot, in the order the regions have in their slot.
  const plans = new Map<string, SlotPlan>();
  for (const [slot, list] of bySlot) {
    const kept = uniqueKey(list.filter((region) => region.kept));
    if (kept.length > 0) {
      plans.set(slot, {
        mode: "close",
        list,
        refs: kept.map((region) => {
          const named = names.get(region.key);
          return { ...keptFacts(region), virtual: named?.virtual ?? "" };
        }),
        keptKeys: new Set(kept.map((region) => region.key)),
        verdicts: new Map()
      });
      continue;
    }

    const visible = list.filter((region) => !region.covered);
    const pageSets = new Map<string, Set<number>>();
    for (const region of visible) {
      let set = pageSets.get(region.key);
      if (!set) {
        set = new Set();
        pageSets.set(region.key, set);
      }
      set.add(region.page);
    }
    let topKey = "";
    let topCount = 0;
    for (const [key, set] of pageSets) {
      if (set.size > topCount) {
        topKey = key;
        topCount = set.size;
      }
    }
    pageSets.clear();
    if (!topKey || isMajority(topCount, total)) continue;
    const topRegion = visible.find((region) => region.key === topKey);
    if (!topRegion) continue;
    plans.set(slot, {
      mode: "ambiguous",
      list: visible,
      topKey,
      top: factsOfText(textOf(topRegion)),
      scores: new Map()
    });
  }

  for (const region of regions) {
    const plan = plans.get(region.slot);
    if (!plan) continue;
    if (plan.mode === "close") {
      if (region.kept || region.covered || plan.keptKeys.has(region.key)) continue;
      if (plan.verdicts.has(region.key)) continue;
      plan.verdicts.set(region.key, closeVerdict(factsOfText(textOf(region)), plan.refs));
    } else {
      if (region.covered || region.key === plan.topKey || plan.scores.has(region.key)) continue;
      plan.scores.set(region.key, jaccard(tokenSet(textOf(region)), plan.top.tokens));
    }
  }

  for (const plan of plans.values()) {
    if (plan.mode === "close") {
      for (const region of plan.list) {
        if (region.kept || region.covered || plan.keptKeys.has(region.key)) continue;
        const verdict = plan.verdicts.get(region.key);
        if (verdict) {
          items.push(item(region, verdict.kind, closeDetail(region.slot, verdict.virtual)));
        }
      }
      continue;
    }
    const similar: Region[] = [];
    const similarPages = new Set<number>();
    for (const region of plan.list) {
      const score = region.key === plan.topKey ? 1 : (plan.scores.get(region.key) ?? 0);
      if (score < SIMILAR) continue;
      similar.push(region);
      similarPages.add(region.page);
    }
    if (!isMajority(similarPages.size, total)) continue;
    for (const region of similar) {
      items.push(item(region, "near-duplicate", ambiguousDetail(region.slot)));
    }
  }
  return items;
}

interface Ref {
  canon: string;
  tokens: Set<string>;
  virtual: string;
}

type CloseVerdict = { kind: string; virtual: string } | null;

/** What a slot's regions are compared with, and the answers so far, by region key. */
type SlotPlan =
  | {
      mode: "close";
      list: Region[];
      refs: Ref[];
      keptKeys: Set<string>;
      verdicts: Map<string, CloseVerdict>;
    }
  | {
      mode: "ambiguous";
      list: Region[];
      topKey: string;
      top: { canon: string; tokens: Set<string> };
      scores: Map<string, number>;
    };

/** How a copy left inline relates to the nearest extracted block of its slot. */
function closeVerdict(info: { canon: string; tokens: Set<string> }, refs: Ref[]): CloseVerdict {
  let best = 0;
  let bestCanon = "";
  let bestVirtual = "";
  for (const ref of refs) {
    const score = jaccard(info.tokens, ref.tokens);
    if (score > best) {
      best = score;
      bestCanon = ref.canon;
      bestVirtual = ref.virtual;
    }
  }
  if (best < SIMILAR || !bestVirtual) return null;
  return { kind: info.canon === bestCanon ? "near-duplicate" : "drift", virtual: bestVirtual };
}

function uniqueKey(list: Region[]): Region[] {
  const seen = new Set<string>();
  const out: Region[] = [];
  for (const region of list) {
    if (seen.has(region.key)) continue;
    seen.add(region.key);
    out.push(region);
  }
  return out;
}

function item(region: Region, kind: string, detail: string): FidelityItem {
  return { page: region.path, kind, detail };
}

function closeDetail(slot: string, virtual: string): string {
  return `Left the ${slot} block inline. It is close to ${virtual} but not an exact match after normalizing the current-page marker.`;
}

function ambiguousDetail(slot: string): string {
  return `Left the ${slot} block inline. Similar copies appear on most pages, and no copy is the same on most pages.`;
}

function dedupe(items: FidelityItem[]): FidelityItem[] {
  const seen = new Set<string>();
  const out: FidelityItem[] = [];
  for (const entry of items) {
    const key = `${entry.page}\0${entry.kind}\0${entry.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  out.sort(
    (a, b) =>
      a.page.localeCompare(b.page) ||
      a.kind.localeCompare(b.kind) ||
      a.detail.localeCompare(b.detail)
  );
  return out;
}

function collect(
  page: HtmlPage,
  html: string,
  nodes: Node[],
  root: number,
  kind: "head" | "body",
  regions: Region[],
  slots: Map<string, string>
): void {
  if (root < 0) return;
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node || !node.closed || node.end <= node.start) continue;
    const depth = depthUnder(nodes, index, root);
    if (depth < 1 || depth > (kind === "head" ? 1 : MAX_DEPTH)) continue;
    if (kind === "head" && pageOwn(node)) continue;
    if (kind === "body" && (node.tag === "script" || node.tag === "style")) continue;
    const chrome =
      CHROME_TAG.has(node.tag) || (node.classFirst !== "" && CHROME_CLASS.test(node.classFirst));
    if (kind === "body" && node.textLen < MIN_TEXT && node.links < MIN_LINKS && !chrome) continue;
    const normalized = normalizeRegion(html, node.start, node.end);
    if (normalized.text.trim() === "" || normalized.text.includes("<!--#include")) continue;
    regions.push({
      page: page.index,
      path: page.path,
      start: node.start,
      end: node.end,
      slot: internSlot(slots, slotOf(nodes, index, root)),
      key: createHash("sha256").update(normalized.text).digest("hex"),
      active: normalized.active,
      tag: node.tag,
      classFirst: node.classFirst,
      id: node.id,
      role: node.role,
      meta: node.meta,
      kept: false,
      covered: false
    });
  }
}

/** Most regions share a few dozen slots, so one string is kept for each. */
function internSlot(slots: Map<string, string>, slot: string): string {
  const known = slots.get(slot);
  if (known !== undefined) return known;
  slots.set(slot, slot);
  return slot;
}

function byPageOf(regions: Region[]): Map<number, Region[]> {
  const byPage = new Map<number, Region[]>();
  for (const region of regions) {
    const list = byPage.get(region.page);
    if (list) list.push(region);
    else byPage.set(region.page, [region]);
  }
  return byPage;
}

/** The text of the first region with each key, for the keys asked for. */
function firstTexts(
  regions: Region[],
  keys: readonly string[],
  textOf: (region: Region) => string
): Map<string, string> {
  const wanted = new Set(keys);
  const texts = new Map<string, string>();
  for (const region of regions) {
    if (!wanted.has(region.key) || texts.has(region.key)) continue;
    texts.set(region.key, textOf(region));
  }
  return texts;
}

/** A head tag that is one page's own: its title, description, canonical, robots, and matching share tags. */
function pageOwn(node: Node): boolean {
  if (node.tag === "title") return true;
  if (node.tag === "meta") return PAGE_META.has(node.meta);
  if (node.tag === "link") return node.meta.split(/\s+/).includes("canonical");
  return false;
}

/**
 * The head tags that are the same on more than half of the pages, in the order
 * the page with the most of them has them, then any other by first appearance.
 * Null when there are none.
 *
 * Every page with one of them gets the whole include, so a `meta` whose key
 * has another value on any page is not shared: that page would end up with
 * both, such as an article's `og:type` next to the shared `website`. And the
 * include sits where a page's first shared tag was, so a shared script or
 * stylesheet that comes after one of the page's own scripts or stylesheets is
 * not shared either, since moving it ahead would change what runs first.
 */
function sharedHead(regions: Region[], total: number): { keys: string[] } | null {
  const pagesByKey = new Map<string, Set<number>>();
  const formsByMeta = new Map<string, Set<string>>();
  for (const region of regions) {
    const set = pagesByKey.get(region.key) ?? new Set<number>();
    set.add(region.page);
    pagesByKey.set(region.key, set);
    if (region.tag === "meta" && region.meta !== "") {
      const forms = formsByMeta.get(region.meta) ?? new Set<string>();
      forms.add(region.key);
      formsByMeta.set(region.meta, forms);
    }
  }
  const shared = new Set<string>();
  for (const [key, set] of pagesByKey) if (isMajority(set.size, total)) shared.add(key);
  for (const forms of formsByMeta.values()) {
    if (forms.size > 1) for (const key of forms) shared.delete(key);
  }

  const pageRegions = new Map<number, Region[]>();
  for (const region of regions) {
    const list = pageRegions.get(region.page) ?? [];
    list.push(region);
    pageRegions.set(region.page, list);
  }
  for (const list of pageRegions.values()) list.sort((a, b) => a.start - b.start);
  let changed = true;
  while (changed) {
    changed = false;
    for (const list of pageRegions.values()) {
      let started = false;
      let ownBefore = false;
      for (const region of list) {
        const isShared = shared.has(region.key);
        if (isShared && ownBefore && runsInOrder(region)) {
          shared.delete(region.key);
          changed = true;
        } else if (isShared) {
          started = true;
        } else if (started && runsInOrder(region)) {
          ownBefore = true;
        }
      }
    }
  }
  if (shared.size === 0) return null;

  const byPage = new Map<number, string[]>();
  for (const region of regions) {
    if (!shared.has(region.key)) continue;
    const list = byPage.get(region.page) ?? [];
    if (!list.includes(region.key)) list.push(region.key);
    byPage.set(region.page, list);
  }
  let reference: string[] = [];
  for (const list of byPage.values()) if (list.length > reference.length) reference = list;
  const keys = [...reference];
  for (const list of byPage.values()) {
    for (const key of list) if (!keys.includes(key)) keys.push(key);
  }
  return { keys };
}

/** A head tag whose place among the others changes what the page does. */
function runsInOrder(region: Region): boolean {
  if (region.tag === "script" || region.tag === "style") return true;
  return region.tag === "link" && region.meta.split(/\s+/).includes("stylesheet");
}

/**
 * The edits for one page's head, given its shared tags: the first becomes the
 * include directive and the others are cut.
 */
function headEdits(html: string, shared: Region[]): Edit[] {
  const own = [...shared].sort((a, b) => a.start - b.start);
  return own.map((region, index) => {
    if (index === 0) {
      return {
        start: region.start,
        end: region.end,
        text: includeDirective(SITE_HEAD_VIRTUAL, undefined)
      };
    }
    const [start, end] = cutRange(html, region.start, region.end);
    return { start, end, text: "" };
  });
}

function depthUnder(nodes: Node[], index: number, root: number): number {
  let depth = 0;
  let current = index;
  while (current !== -1 && depth <= MAX_DEPTH + 1) {
    if (current === root) return depth;
    current = nodes[current]?.parent ?? -1;
    depth += 1;
  }
  return -1;
}

function slotOf(nodes: Node[], index: number, root: number): string {
  const parts: string[] = [];
  let current = index;
  let guard = 0;
  while (current !== -1 && current !== root && guard < 16) {
    const node = nodes[current];
    if (!node) break;
    parts.push(node.classFirst ? `${node.tag}.${node.classFirst}` : node.tag);
    current = node.parent;
    guard += 1;
  }
  parts.reverse();
  return parts.join("/");
}

function scan(html: string): Node[] {
  const nodes: Node[] = [];
  const stack: number[] = [];

  function appendText(text: string): void {
    if (text.length === 0) return;
    for (const index of stack) nodes[index]?.parts.push(text);
  }

  function closeNode(index: number, end: number, closed: boolean): void {
    const node = nodes[index];
    if (!node) return;
    node.end = end;
    node.closed = closed;
    node.textLen = node.parts.join("").trim().length;
    node.parts = [];
  }

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      appendText(html.slice(i));
      break;
    }
    if (lt > i) appendText(html.slice(i, lt));
    const tag = readTag(html, lt);
    if (!tag || tag.end <= lt) {
      appendText("<");
      i = lt + 1;
      continue;
    }
    if (tag.kind === "comment" || tag.kind === "other") {
      i = tag.end;
      continue;
    }
    if (tag.kind === "close") {
      let found = -1;
      for (let slot = stack.length - 1; slot >= 0; slot -= 1) {
        const index = stack[slot];
        if (index !== undefined && nodes[index]?.tag === tag.name) {
          found = slot;
          break;
        }
      }
      if (found >= 0) {
        while (stack.length - 1 > found) {
          const index = stack.pop();
          if (index !== undefined) closeNode(index, lt, false);
        }
        const index = stack.pop();
        if (index !== undefined) closeNode(index, tag.end, true);
      }
      i = tag.end;
      continue;
    }

    const index = nodes.length;
    const parent = stack.length > 0 ? (stack[stack.length - 1] ?? -1) : -1;
    nodes.push({
      tag: tag.name,
      start: lt,
      end: tag.end,
      classFirst: classFirstOf(tag.attrs),
      id: attrValue(tag.attrs, "id"),
      role: attrValue(tag.attrs, "role").toLowerCase(),
      meta:
        tag.name === "meta"
          ? metaKey(tag.attrs)
          : tag.name === "link"
            ? attrValue(tag.attrs, "rel").toLowerCase()
            : "",
      parent,
      closed: false,
      links: 0,
      textLen: 0,
      parts: []
    });
    if (tag.name === "a") {
      for (const ancestor of stack) nodes[ancestor]!.links += 1;
    }
    if (tag.selfClosing || VOID.has(tag.name)) {
      const node = nodes[index];
      if (node) {
        node.closed = true;
        node.end = tag.end;
      }
      i = tag.end;
      continue;
    }
    stack.push(index);
    if (RAW.has(tag.name)) {
      const close = findClose(html, tag.end, tag.name, html.length);
      appendText(html.slice(tag.end, close ? close.contentEnd : html.length));
      stack.pop();
      closeNode(index, close ? close.end : html.length, close !== null);
      i = close ? close.end : html.length;
      continue;
    }
    i = tag.end;
  }
  while (stack.length > 0) {
    const index = stack.pop();
    if (index !== undefined) closeNode(index, html.length, false);
  }
  return nodes;
}

function attrValue(attrs: Attr[], name: string): string {
  return attrs.find((attr) => attr.name === name)?.value.trim() ?? "";
}

function metaKey(attrs: Attr[]): string {
  const named = attrValue(attrs, "property") || attrValue(attrs, "name");
  if (named) return named.toLowerCase();
  if (attrs.some((attr) => attr.name === "charset")) return "charset";
  const equiv = attrValue(attrs, "http-equiv");
  return equiv ? `http-equiv:${equiv.toLowerCase()}` : "";
}

function classFirstOf(attrs: Attr[]): string {
  const cls = attrs.find((attr) => attr.name === "class");
  if (!cls) return "";
  for (const token of cls.value.split(/\s+/)) {
    if (token && !STATE_CLASS.has(token)) return token;
  }
  return "";
}

function normalizeRegion(
  html: string,
  start: number,
  end: number
): { text: string; active?: string } {
  let out = "";
  let i = start;
  let active: string | undefined;
  while (i < end) {
    const lt = html.indexOf("<", i);
    if (lt < 0 || lt >= end) {
      out += html.slice(i, end);
      break;
    }
    out += html.slice(i, lt);
    const tag = readTag(html, lt);
    if (!tag || tag.end <= lt) {
      out += "<";
      i = lt + 1;
      continue;
    }
    if (tag.kind === "open" && RAW.has(tag.name) && !tag.selfClosing && !VOID.has(tag.name)) {
      const rewritten = rewriteOpen(html, tag);
      out += rewritten.raw;
      if (active === undefined && rewritten.active) active = rewritten.active;
      const close = findClose(html, tag.end, tag.name, end);
      if (!close) {
        out += html.slice(tag.end, end);
        break;
      }
      out += html.slice(tag.end, close.end);
      i = close.end;
      continue;
    }
    if (tag.kind === "open") {
      const rewritten = rewriteOpen(html, tag);
      out += rewritten.raw;
      if (active === undefined && rewritten.active) active = rewritten.active;
      i = Math.min(tag.end, end);
      continue;
    }
    const stop = Math.min(tag.end, end);
    out += html.slice(lt, stop);
    i = stop;
  }
  return active === undefined ? { text: out } : { text: out, active };
}

function rewriteOpen(html: string, tag: Tag): { raw: string; active?: string } {
  const original = html.slice(tag.start, tag.end);
  const classAttr = tag.attrs.find((attr) => attr.name === "class");
  const aria = tag.attrs.find((attr) => attr.name === "aria-current");
  const href = tag.attrs.find((attr) => attr.name === "href");
  const edits: Array<{ start: number; end: number; text: string }> = [];
  let current = false;
  if (aria) {
    edits.push({ start: aria.start, end: aria.end, text: "" });
    current = true;
  }
  if (classAttr) {
    const tokens = classAttr.value.split(/\s+/).filter(Boolean);
    const kept = tokens.filter((token) => !STATE_CLASS.has(token));
    if (kept.length !== tokens.length) {
      if (tokens.some((token) => CURRENT_CLASS.has(token))) current = true;
      if (kept.length === 0) edits.push({ start: classAttr.start, end: classAttr.end, text: "" });
      else {
        const quote = classAttr.quote === "'" ? "'" : classAttr.quote;
        const value = kept.join(" ");
        const rendered = quote ? ` class=${quote}${value}${quote}` : ` class=${value}`;
        edits.push({ start: classAttr.start, end: classAttr.end, text: rendered });
      }
    }
  }
  if (edits.length === 0) return { raw: original };
  edits.sort((a, b) => a.start - b.start);
  for (let index = 1; index < edits.length; index += 1) {
    const prev = edits[index - 1];
    const next = edits[index];
    if (!prev || !next || next.start < prev.end) return { raw: original };
  }
  let raw = original;
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index];
    if (!edit) continue;
    const relStart = edit.start - tag.start;
    const relEnd = edit.end - tag.start;
    if (relStart < 0 || relEnd > raw.length || relStart > relEnd) return { raw: original };
    raw = raw.slice(0, relStart) + edit.text + raw.slice(relEnd);
  }
  if (current && tag.name === "a" && href && href.value !== "") return { raw, active: href.value };
  return { raw };
}

function canonical(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const tag = readTag(html, lt);
    if (!tag || tag.end <= lt) {
      out += "<";
      i = lt + 1;
      continue;
    }
    if (tag.kind === "open") {
      const attrs = [...tag.attrs].sort(
        (a, b) => a.name.localeCompare(b.name) || a.value.localeCompare(b.value)
      );
      let built = `<${tag.name}`;
      for (const attr of attrs) {
        if (attr.quote) built += ` ${attr.name}=${attr.quote}${attr.value}${attr.quote}`;
        else if (html.slice(attr.start, attr.end).includes("="))
          built += ` ${attr.name}=${attr.value}`;
        else built += ` ${attr.name}`;
      }
      built += tag.selfClosing ? "/>" : ">";
      out += built;
      if (RAW.has(tag.name) && !tag.selfClosing && !VOID.has(tag.name)) {
        const close = findClose(html, tag.end, tag.name, html.length);
        if (close) {
          out += html.slice(tag.end, close.end);
          i = close.end;
          continue;
        }
      }
    } else if (tag.kind === "close") {
      out += `</${tag.name}>`;
    } else {
      out += html.slice(lt, tag.end);
    }
    i = tag.end;
  }
  return out.replace(/\s+/g, " ").trim();
}

function tokenSet(html: string): Set<string> {
  const set = new Set<string>();
  const text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .toLowerCase();
  for (const word of text.split(/[^a-z0-9]+/)) {
    if (word) set.add(word);
  }
  const hrefs = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const match of html.matchAll(hrefs)) {
    const href = match[1] ?? match[2] ?? match[3];
    if (href) set.add(`href:${href}`);
  }
  return set;
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  const [small, large] = left.size < right.size ? [left, right] : [right, left];
  for (const token of small) {
    if (large.has(token)) shared += 1;
  }
  const union = left.size + right.size - shared;
  return union === 0 ? 0 : shared / union;
}

function findClose(
  html: string,
  from: number,
  name: string,
  limit: number
): { contentEnd: number; end: number } | null {
  const last = Math.min(limit, html.length);
  for (let i = from; i < last; i += 1) {
    if (html[i] !== "<" || html[i + 1] !== "/") continue;
    let cursor = i + 2;
    let matched = 0;
    while (matched < name.length && cursor < last) {
      const char = html[cursor] ?? "";
      const folded =
        char >= "A" && char <= "Z" ? String.fromCharCode(char.charCodeAt(0) + 32) : char;
      if (folded !== name[matched]) break;
      cursor += 1;
      matched += 1;
    }
    if (matched !== name.length) continue;
    while (cursor < last && isSpace(html[cursor] ?? "")) cursor += 1;
    if (html[cursor] === ">") return { contentEnd: i, end: cursor + 1 };
  }
  return null;
}

function readTag(html: string, start: number): Tag | null {
  if (html[start] !== "<") return null;
  if (html.startsWith("<!--", start)) {
    const end = html.indexOf("-->", start + 4);
    return {
      kind: "comment",
      name: "",
      start,
      end: end < 0 ? html.length : end + 3,
      attrs: [],
      selfClosing: false
    };
  }
  const second = html[start + 1];
  if (second === "!" || second === "?") {
    const end = html.indexOf(">", start + 2);
    return {
      kind: "other",
      name: "",
      start,
      end: end < 0 ? html.length : end + 1,
      attrs: [],
      selfClosing: false
    };
  }
  const closing = second === "/";
  let i = start + (closing ? 2 : 1);
  if (!isNameStart(html[i] ?? "")) return null;
  const nameStart = i;
  i += 1;
  while (isNameChar(html[i] ?? "")) i += 1;
  const name = html.slice(nameStart, i).toLowerCase();
  const attrs: Attr[] = [];
  while (i < html.length) {
    const whitespace = i;
    while (isSpace(html[i] ?? "")) i += 1;
    const char = html[i];
    if (char === undefined) break;
    if (char === ">") {
      return {
        kind: closing ? "close" : "open",
        name,
        start,
        end: i + 1,
        attrs,
        selfClosing: false
      };
    }
    if (char === "/" && html[i + 1] === ">") {
      return { kind: "open", name, start, end: i + 2, attrs, selfClosing: true };
    }
    if (!isAttrName(char)) {
      const end = html.indexOf(">", i);
      return {
        kind: closing ? "close" : "open",
        name,
        start,
        end: end < 0 ? html.length : end + 1,
        attrs,
        selfClosing: false
      };
    }
    const nameAt = i;
    while (isAttrName(html[i] ?? "")) i += 1;
    const attrName = html.slice(nameAt, i).toLowerCase();
    while (isSpace(html[i] ?? "")) i += 1;
    let value = "";
    let quote: '"' | "'" | "" = "";
    if (html[i] === "=") {
      i += 1;
      while (isSpace(html[i] ?? "")) i += 1;
      const q = html[i];
      if (q === '"' || q === "'") {
        quote = q;
        i += 1;
        const valueStart = i;
        const endQuote = html.indexOf(q, i);
        if (endQuote < 0) {
          value = html.slice(valueStart);
          i = html.length;
        } else {
          value = html.slice(valueStart, endQuote);
          i = endQuote + 1;
        }
      } else {
        const valueStart = i;
        while (i < html.length && !isSpace(html[i] ?? "") && html[i] !== ">") i += 1;
        value = html.slice(valueStart, i);
      }
    }
    attrs.push({ name: attrName, value, quote, start: whitespace, end: i });
  }
  return { kind: closing ? "close" : "open", name, start, end: i, attrs, selfClosing: false };
}

function isSpace(char: string): boolean {
  return char === " " || char === "\n" || char === "\r" || char === "\t" || char === "\f";
}

function isNameStart(char: string): boolean {
  return (char >= "A" && char <= "Z") || (char >= "a" && char <= "z");
}

function isNameChar(char: string): boolean {
  return (
    isNameStart(char) ||
    (char >= "0" && char <= "9") ||
    char === "-" ||
    char === ":" ||
    char === "_"
  );
}

function isAttrName(char: string): boolean {
  return (
    char !== "" && !isSpace(char) && char !== "=" && char !== ">" && char !== "/" && char !== "<"
  );
}
