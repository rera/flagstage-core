import {
  applyEdits,
  attr,
  classes,
  decodeEntities,
  elements,
  normalizeText,
  parseHtml,
  walk,
  type Document,
  type Edit,
  type ElementNode,
  type TextNode
} from "./html";
import { escapeAttr, escapeHtml } from "./env";
import type { Candidate, DataObject } from "./data";
import { DATE_STYLES, dateText, slugOf } from "./template";

/**
 * Derives a template from real published pages.
 *
 * Contentful stores content, not layout. The layout is in the site's front
 * end. So the template comes from what that front end produced: a few
 * published pages of one content type, fetched from the public site, each
 * paired with the entry it shows.
 *
 * For each sampled page, every value of its entry (title, dates, author name,
 * image, tags, body) is searched for in the page's text, attributes, and
 * JSON-LD. Where a value is found, it is replaced with a placeholder, by
 * splicing the original markup, so everything else on the page stays byte for
 * byte. The values found in one page are then compared with the other pages.
 * A placeholder stays only when the same value shows up in the same place in
 * enough of the pages, which keeps a coincidence (a tag that happens to match
 * a menu item) out of the template.
 *
 * This is deterministic. It does not call a model.
 */

export type Sample = {
  url: string;
  html: string;
  data: DataObject;
  candidates: Candidate[];
};

export type Binding = {
  /** Placeholder path, such as `title` or `author.name`. */
  path: string;
  where: string;
  /** Pages the binding was found in. */
  seen: number;
};

export type TemplateArea = {
  kind: "video" | "embed" | "related";
  evidence: string;
  where: string;
};

/**
 * A list of different kinds of linked entries (page sections) that the page
 * template renders as one `{{{cf.<list>Html}}}` block. The rows are the
 * sampled markup of each entry, so a later step can derive a template for the
 * entry's own type from it.
 */
export type BlockRows = {
  sample: Sample;
  list: string;
  rows: Array<{ index: number; html: string }>;
};

export type Derived = {
  html: string;
  bindings: Binding[];
  blocks: BlockRows[];
  /** The sample the template's markup was taken from. */
  base: Sample;
  areas: TemplateArea[];
  notes: string[];
  samples: number;
  confidence: "high" | "medium" | "low";
};

type Unit = {
  key: string;
  path: string;
  where: string;
  edits: Edit[];
  priority: number;
  area?: TemplateArea;
  /** For a list unit: the list and the signature of the element holding its rows. */
  container?: { list: string; where: string; block: boolean };
  /** For a list unit: how many entries it found in the page. */
  count?: number;
  /** For a list unit: the rows sit among other rows of the same shape that are not in the list. */
  crowded?: boolean;
  /** For a block unit: the markup of each row and the index of the list item it shows. */
  rows?: Array<{ index: number; html: string }>;
};

const SKIP_ATTRS = new Set([
  "class",
  "id",
  "style",
  "rel",
  "type",
  "charset",
  "lang",
  "dir",
  "role",
  "action",
  "formaction",
  "data-flagstage-form"
]);
const CHROME = new Set(["header", "footer", "nav"]);
const DYNAMIC_TAGS = new Set(["iframe", "video", "embed", "object"]);

export function deriveTemplate(
  samples: Sample[],
  options: {
    /** Dotted path of the body field in the data, if the type has one. */
    bodyPath: string | undefined;
    /** Entry published at a path on the site, for spotting lists of links to other pages. */
    looksLikePage: (path: string) => boolean;
    selfPaths: (sampleIndex: number) => string;
    origin: string;
  }
): Derived | null {
  const usable = samples.filter((sample) => sample.html.trim() !== "");
  if (usable.length === 0) return null;
  const first = usable.map((sample) => planSample(sample, options.bodyPath, new Map()));
  const hints = new Map<string, { where: string; block: boolean }>();
  for (const units of first) {
    for (const unit of units) {
      if (unit.container && !hints.has(unit.container.list)) {
        hints.set(unit.container.list, unit.container);
      }
    }
  }
  const perSample =
    hints.size === 0 ? first : usable.map((sample) => planSample(sample, options.bodyPath, hints));
  const total = usable.length;

  const counts = new Map<string, number>();
  for (const units of perSample) {
    for (const key of new Set(units.map((unit) => unit.key))) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const accepted = (unit: Unit): boolean => {
    const seen = counts.get(unit.key) ?? 0;
    if (total === 1) return true;
    if (unit.priority === 0) return seen >= Math.ceil(total / 2);
    if (unit.priority >= 2) return seen >= 1;
    return seen >= 2;
  };

  let best = 0;
  let bestScore = -1;
  perSample.forEach((units, index) => {
    const score = units.filter(accepted).length;
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  const base = usable[best];
  const baseUnits = (perSample[best] ?? []).filter(accepted);
  if (!base) return null;

  const hasTitle = baseUnits.some(
    (unit) => /^(title|headline)$|\.title$/.test(unit.path) || unit.path === "title"
  );
  if (!hasTitle) return null;

  const claimed: Edit[] = baseUnits.flatMap((unit) => unit.edits);
  const baseDoc = parseHtml(base.html);
  const soft = new Set(baseUnits.filter((unit) => !unit.container).flatMap((unit) => unit.edits));
  const extra = dynamicUnits(baseDoc, best, usable, claimed, soft, options);
  for (const unit of extra) claimed.push(...unit.edits);

  // A list of links to other pages replaces any coincidental binding inside it, such as a headline that happens to be in the list.
  const areaSpans = extra.flatMap((unit) => (unit.area?.kind === "related" ? unit.edits : []));
  const kept = baseUnits.filter(
    (unit) =>
      !unit.edits.every((edit) =>
        areaSpans.some((span) => edit.start >= span.start && edit.end <= span.end)
      )
  );
  const all = [...kept, ...extra];
  const html = applyEdits(
    base.html,
    all.flatMap((unit) => unit.edits)
  );
  const bindings: Binding[] = kept
    .filter((unit) => unit.priority > 0 || unit.path !== "")
    .map((unit) => ({ path: unit.path, where: unit.where, seen: counts.get(unit.key) ?? 0 }));
  const notes: string[] = [];
  if (total === 1) notes.push("Only one page could be sampled, so no value was cross-checked.");
  const hasBody = baseUnits.some((unit) => unit.path === options.bodyPath);
  if (options.bodyPath && !hasBody) {
    notes.push("The body was not found as one block in the sampled pages.");
  }
  const blocks: BlockRows[] = [];
  perSample.forEach((units, index) => {
    const sample = usable[index];
    if (!sample) return;
    for (const unit of units) {
      if (unit.rows && unit.container && accepted(unit)) {
        blocks.push({ sample, list: unit.container.list, rows: unit.rows });
      }
    }
  });
  return {
    html,
    bindings,
    blocks,
    base,
    areas: extra.flatMap((unit) => (unit.area ? [unit.area] : [])),
    notes,
    samples: total,
    confidence: total >= 3 && hasBody ? "high" : hasBody || total >= 2 ? "medium" : "low"
  };
}

type Located = { start: number; end: number };

function overlaps(left: Located, right: Located): boolean {
  if (left.start === left.end) return right.start < left.start && left.start < right.end;
  if (right.start === right.end) return left.start < right.start && right.start < left.end;
  return left.start < right.end && right.start < left.end;
}

function sig(el: ElementNode | null): string {
  if (!el || el.tag === "#root") return "";
  const names = classes(el)
    .filter((name) => !/\d{3,}|^(active|current|selected|open|is-)/i.test(name))
    .slice(0, 3)
    .sort();
  let base = `${el.tag}${names.map((name) => `.${name}`).join("")}`;
  if (el.tag === "meta") {
    const key = attr(el, "property") ?? attr(el, "name") ?? attr(el, "itemprop");
    if (key) base = `meta[${key}]`;
  }
  return base;
}

function path4(el: ElementNode | null): string {
  const parts: string[] = [];
  let node = el;
  while (node && node.tag !== "#root" && parts.length < 4) {
    parts.unshift(sig(node));
    node = node.parent;
  }
  return parts.join(">");
}

function compact(value: string): string {
  return value.replace(/\s+/g, "");
}

function planSample(
  sample: Sample,
  bodyPath: string | undefined,
  hints: ReadonlyMap<string, { where: string; block: boolean }>
): Unit[] {
  const doc = parseHtml(sample.html);
  const units: Unit[] = [];
  const accepted: Located[] = [];
  const claim = (unit: Unit): boolean => {
    for (const edit of unit.edits) {
      if (accepted.some((other) => overlaps(edit, other))) return false;
    }
    accepted.push(...unit.edits);
    units.push(unit);
    return true;
  };
  const els = elements(doc.root);

  const bodyCandidate = bodyPath
    ? sample.candidates.find(
        (candidate) => candidate.kind === "html" && candidate.path === bodyPath
      )
    : undefined;
  if (bodyCandidate) {
    const unit = bodyUnit(els, bodyCandidate);
    if (unit) claim(unit);
  }

  const lists = new Map<string, Candidate[]>();
  for (const candidate of sample.candidates) {
    if (!candidate.item) continue;
    const list = lists.get(candidate.item.list) ?? [];
    list.push(candidate);
    lists.set(candidate.item.list, list);
  }
  const taken = new Set<ElementNode>();
  for (const [list, items] of lists) {
    const unit = listUnit(doc, list, items, hints.get(list), taken);
    if (!unit || !claim(unit)) continue;
    // Tabs, a menu and its sections: the same entries can be listed twice. A second run of rows
    // counts only when it covers as many entries as the first, so a coincidence is not taken for one.
    const again = listUnit(doc, list, items, hints.get(list), taken);
    if (
      again &&
      again.rows === undefined &&
      !again.crowded &&
      again.count === unit.count &&
      (again.count ?? 0) >= 2
    ) {
      claim(again);
    }
  }

  const singles = sample.candidates
    .filter((candidate) => !candidate.item && candidate.kind !== "html")
    .filter((candidate) => candidate.kind === "asset" || normalizeText(candidate.text).length >= 3)
    .sort((left, right) => right.text.length - left.text.length);
  for (const candidate of singles) {
    for (const unit of singleUnits(doc, els, candidate)) claim(unit);
  }
  return units;
}

function bodyUnit(els: ElementNode[], candidate: Candidate): Unit | null {
  const target = compact(normalizeText(candidate.text));
  if (target.length < 40) return null;
  const head = target.slice(0, 40);
  const tail = target.slice(-40);
  const memo = new Map<ElementNode, string>();
  const textFor = (el: ElementNode): string => {
    const cached = memo.get(el);
    if (cached !== undefined) return cached;
    let out = "";
    for (const child of el.children) {
      if (child.kind === "text") out += compact(decodeEntities(child.raw));
      else if (child.tag !== "script" && child.tag !== "style") out += textFor(child);
    }
    memo.set(el, out);
    return out;
  };
  let best: ElementNode | null = null;
  for (const el of els) {
    if (CHROME.has(el.tag) || el.tag === "body" || el.tag === "html" || el.tag === "head") continue;
    const text = textFor(el);
    if (!text.includes(head) || !text.includes(tail)) continue;
    if (!best || el.end - el.start < best.end - best.start) best = el;
  }
  if (!best) return null;
  while (
    best.parent &&
    best.parent.tag !== "#root" &&
    !["article", "main", "body", "html", "section"].includes(best.parent.tag) &&
    textFor(best.parent) === textFor(best)
  ) {
    best = best.parent;
  }
  const extent = Math.max(target.length, compact(normalizeText(candidate.full ?? "")).length);
  if (textFor(best).length > extent * 1.6 + 200) return null;
  return {
    key: `body|${path4(best)}`,
    path: candidate.path,
    where: path4(best),
    priority: 0,
    edits: [{ start: best.openEnd, end: best.closeStart, text: `{{{cf.${candidate.path}}}}` }]
  };
}

function textNodes(el: ElementNode): TextNode[] {
  const out: TextNode[] = [];
  walk(el, (node) => {
    if (node.kind === "text") out.push(node);
  });
  return out;
}

function inScript(node: TextNode): "json" | "skip" | null {
  const parent = node.parent;
  if (!parent) return null;
  if (parent.tag === "script") {
    return (attr(parent, "type") ?? "").includes("ld+json") ? "json" : "skip";
  }
  if (parent.tag === "style") return "skip";
  return null;
}

type Hit = { edit: Edit; where: string; wrap?: ElementNode };

function findText(
  root: ElementNode,
  needles: ReadonlyArray<{ text: string; placeholder: (json: boolean) => string }>,
  within?: Located,
  exact = false
): Hit[] {
  const hits: Hit[] = [];
  const nodes = textNodes(root);
  for (const node of nodes) {
    if (within && (node.start < within.start || node.end > within.end)) continue;
    const mode = inScript(node);
    if (mode === "skip") continue;
    for (const needle of needles) {
      const wanted = normalizeText(needle.text);
      if (!wanted) continue;
      const normalized = normalizeText(node.raw);
      const json = mode === "json";
      if (!json && normalized === wanted) {
        const lead = node.raw.length - node.raw.trimStart().length;
        const trail = node.raw.length - node.raw.trimEnd().length;
        hits.push({
          edit: {
            start: node.start + lead,
            end: node.end - trail,
            text: needle.placeholder(false)
          },
          where: `${path4(node.parent)}#text`
        });
        continue;
      }
      if (exact || wanted.length < 8) continue;
      const variants = json
        ? [wanted, JSON.stringify(wanted).slice(1, -1)]
        : [wanted, escapeHtml(wanted)];
      for (const variant of variants) {
        const at = node.raw.indexOf(variant);
        if (at === -1) continue;
        hits.push({
          edit: {
            start: node.start + at,
            end: node.start + at + variant.length,
            text: needle.placeholder(json)
          },
          where: `${path4(node.parent)}#text`
        });
        break;
      }
    }
  }
  return hits;
}

function findAttrs(
  doc: Document,
  els: ElementNode[],
  needles: ReadonlyArray<{ text: string; placeholder: () => string; whole?: boolean }>,
  within?: Located
): Hit[] {
  const hits: Hit[] = [];
  for (const el of els) {
    if (within && (el.start < within.start || el.end > within.end)) continue;
    for (const item of el.attrs) {
      if (item.start < 0 || SKIP_ATTRS.has(item.name)) continue;
      if (item.name === "href" || item.name === "src" || item.name === "srcset") continue;
      for (const needle of needles) {
        const wanted = normalizeText(needle.text);
        if (!wanted) continue;
        const value = normalizeText(item.value);
        if (value === wanted) {
          hits.push({
            edit: { start: item.start, end: item.end, text: needle.placeholder() },
            where: `${path4(el)}@${item.name}`
          });
          break;
        }
        if (wanted.length < 8 || needle.whole) continue;
        const raw = doc.html.slice(item.start, item.end);
        const variants = [wanted, escapeAttr(wanted), escapeHtml(wanted)];
        const hit = variants.find((variant) => raw.includes(variant));
        if (hit) {
          const at = raw.indexOf(hit);
          hits.push({
            edit: {
              start: item.start + at,
              end: item.start + at + hit.length,
              text: needle.placeholder()
            },
            where: `${path4(el)}@${item.name}`
          });
          break;
        }
      }
    }
  }
  return hits;
}

function singleUnits(doc: Document, els: ElementNode[], candidate: Candidate): Unit[] {
  const units: Unit[] = [];
  const make = (hits: Hit[], path: string, priority: number): void => {
    for (const hit of hits) {
      units.push({
        key: `${path}|${hit.where}`,
        path,
        where: hit.where,
        priority,
        edits: [hit.edit]
      });
    }
  };
  if (candidate.kind === "text") {
    const priority = candidate.text.length >= 12 ? 2 : 1;
    const p = candidate.path;
    make(
      [
        ...findText(doc.root, [
          { text: candidate.text, placeholder: (json) => `{{cf.${p}${json ? "|json" : ""}}}` }
        ]),
        ...findAttrs(doc, els, [{ text: candidate.text, placeholder: () => `{{cf.${p}}}` }])
      ],
      p,
      priority
    );
  } else if (candidate.kind === "date" && candidate.iso) {
    const iso = candidate.iso;
    const p = candidate.path;
    const stamp = new Date(iso).getTime();
    const needles = DATE_STYLES.map((style) => ({
      text: dateText(iso, style),
      placeholder: (json: boolean) => `{{cf.${p}|date:${style}${json ? "|json" : ""}}}`
    }));
    make(findText(doc.root, needles), p, 2);
    make(
      findText(doc.root, [
        { text: iso, placeholder: (json) => `{{cf.${p}|date:iso${json ? "|json" : ""}}}` },
        {
          text: iso.slice(0, 10),
          placeholder: (json) => `{{cf.${p}|date:ymd${json ? "|json" : ""}}}`
        }
      ]),
      p,
      2
    );
    const attrHits: Hit[] = [];
    for (const el of els) {
      for (const item of el.attrs) {
        if (item.start < 0 || !["datetime", "content", "value"].includes(item.name)) continue;
        if (!/^\d{4}-\d{2}-\d{2}/.test(item.value)) continue;
        const parsed = new Date(item.value).getTime();
        if (Number.isNaN(parsed)) continue;
        if (item.value.length <= 10) {
          if (item.value === iso.slice(0, 10)) {
            attrHits.push({
              edit: { start: item.start, end: item.end, text: `{{cf.${p}|date:ymd}}` },
              where: `${path4(el)}@${item.name}`
            });
          }
        } else if (parsed === stamp) {
          attrHits.push({
            edit: { start: item.start, end: item.end, text: `{{cf.${p}|date:iso}}` },
            where: `${path4(el)}@${item.name}`
          });
        }
      }
    }
    make(attrHits, p, 2);
  } else if (candidate.kind === "asset" && candidate.assetId) {
    const p = candidate.path;
    const seenWrap = new Set<number>();
    for (const edit of assetEdits(doc, els, candidate.assetId)) {
      const unit: Unit = {
        key: `${p}.src|${edit.where}`,
        path: `${p}.src`,
        where: edit.where,
        priority: 2,
        edits: [{ start: edit.start, end: edit.end, text: `{{cf.${p}.src}}` }]
      };
      if (edit.wrap && !seenWrap.has(edit.wrap.start)) {
        seenWrap.add(edit.wrap.start);
        unit.edits.push({
          start: edit.wrap.start,
          end: edit.wrap.start,
          text: `<!--cf:if ${p}-->`
        });
        unit.edits.push({ start: edit.wrap.end, end: edit.wrap.end, text: "<!--cf:end-->" });
      }
      units.push(unit);
    }
  }
  return units;
}

type AssetHit = Edit & { where: string; wrap: ElementNode | undefined };

/** Every address in an attribute that names the asset, with the markup that should be dropped when the asset is missing. */
function assetEdits(doc: Document, els: ElementNode[], id: string, within?: Located): AssetHit[] {
  const hits: AssetHit[] = [];
  const re = /(?:https?:)?\/\/[^\s"',)]*|\/[^\s"',)]*/g;
  for (const el of els) {
    if (within && (el.start < within.start || el.end > within.end)) continue;
    for (const item of el.attrs) {
      if (item.start < 0) continue;
      const raw = doc.html.slice(item.start, item.end);
      if (!raw.includes(id)) continue;
      for (const match of raw.matchAll(re)) {
        if (!match[0].includes(id)) continue;
        const at = match.index ?? 0;
        hits.push({
          start: item.start + at,
          end: item.start + at + match[0].length,
          text: "",
          where: `${path4(el)}@${item.name}`,
          wrap: wrapperFor(el)
        });
      }
    }
  }
  return hits;
}

function isAddress(value: string): boolean {
  return /^(https?:\/\/|\/(?!\/))\S+$/.test(value.trim());
}

function wrapperFor(el: ElementNode): ElementNode | undefined {
  if (el.tag !== "img" && el.tag !== "source") return undefined;
  let node: ElementNode = el;
  while (node.parent && (node.parent.tag === "picture" || node.parent.tag === "figure")) {
    node = node.parent;
  }
  return node;
}

/**
 * A list of linked entries (tags, authors, related pages) that appears in the
 * page as a run of sibling rows. The first row becomes the repeated block.
 */
function listUnit(
  doc: Document,
  list: string,
  items: Candidate[],
  hint: { where: string; block: boolean } | undefined,
  taken: Set<ElementNode>
): Unit | null {
  const container = hint?.where;
  const byIndex = new Map<number, Candidate[]>();
  for (const candidate of items) {
    const index = candidate.item?.index ?? 0;
    const group = byIndex.get(index) ?? [];
    group.push(candidate);
    byIndex.set(index, group);
  }
  const found: Array<{ index: number; options: Array<{ el: ElementNode; label: string }> }> = [];
  for (const [index, group] of [...byIndex].sort((left, right) => left[0] - right[0])) {
    const labels = group
      .filter(
        (candidate) =>
          candidate.kind === "text" &&
          normalizeText(candidate.text).length >= 2 &&
          !/^(https?:|\/)/.test(candidate.text) &&
          !candidate.path.endsWith(".slug")
      )
      .sort((left, right) => right.text.length - left.text.length);
    const options: Array<{ el: ElementNode; label: string }> = [];
    const nodes = textNodes(doc.root);
    for (const label of labels) {
      const hits = findText(
        doc.root,
        [{ text: label.text, placeholder: () => "" }],
        undefined,
        true
      )
        .filter((hit) => !hit.where.startsWith("html>head"))
        .flatMap((hit) => {
          const at = nodes.find(
            (candidate) => candidate.start <= hit.edit.start && candidate.end >= hit.edit.end
          );
          return at?.parent && !taken.has(at.parent) ? [at.parent] : [];
        });
      for (const el of hits) {
        if (!options.some((option) => option.el === el)) {
          options.push({ el, label: normalizeText(label.text) });
        }
      }
    }
    if (options.length > 0) found.push({ index, options });
  }
  // The same text can sit in a menu, a byline, and the list. The rows are the matches that share a shape.
  const shapes = new Map<string, number>();
  for (const item of found) {
    for (const shape of new Set(item.options.map((option) => path4(option.el)))) {
      shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
    }
  }
  const weight = (el: ElementNode) => (shapes.get(path4(el)) ?? 0) * 2 + (insideChrome(el) ? 0 : 1);
  const leaves = found.map((item) => {
    const best = item.options.reduce((top, option) => {
      const gain = weight(option.el) - weight(top.el);
      return gain > 0 || (gain === 0 && option.el.start < top.el.start) ? option : top;
    });
    return { index: item.index, leaf: best.el, label: best.label };
  });
  if (leaves.length === 0) return null;
  let rows: Array<{ index: number; row: ElementNode }>;
  if (leaves.length === 1) {
    const only = leaves[0];
    if (!only) return null;
    let row: ElementNode | null = null;
    if (container) {
      for (let node: ElementNode | null = only.leaf; node?.parent; node = node.parent) {
        if (path4(node.parent) === container) {
          row = node;
          break;
        }
      }
    }
    rows = [{ index: only.index, row: row ?? rowFor(only.leaf, only.label) }];
  } else {
    const ancestor = commonAncestor(leaves.map((item) => item.leaf));
    if (!ancestor) return null;
    rows = [];
    for (const item of leaves) {
      let row: ElementNode | null = item.leaf;
      while (row && row.parent !== ancestor) row = row.parent;
      if (!row) return null;
      rows.push({ index: item.index, row });
    }
    if (new Set(rows.map((entry) => entry.row)).size !== rows.length) return null;
  }
  rows.sort((left, right) => left.row.start - right.row.start);
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first || !last) return null;
  const parent = first.row.parent;
  if (!parent || rows.some((entry) => entry.row.parent !== parent)) return null;
  const holder = path4(parent);
  const where = `${holder}>${sig(first.row)}`;
  const run = parent.children.filter((child): child is ElementNode => child.kind === "el");
  const from = run.indexOf(first.row);
  const to = run.indexOf(last.row);
  if (from === -1 || to < from) return null;
  let runStart = run.indexOf(first.row);
  let runEnd = run.indexOf(last.row);
  while (runStart > 0 && sig(run[runStart - 1] ?? null) === sig(first.row)) runStart -= 1;
  while (runEnd < run.length - 1 && sig(run[runEnd + 1] ?? null) === sig(last.row)) runEnd += 1;
  const spanStart = run[runStart]?.start ?? first.row.start;
  const spanEnd = run[runEnd]?.end ?? last.row.end;
  for (const item of leaves) taken.add(item.leaf);
  const homogeneous = new Set(rows.map((entry) => sig(entry.row))).size === 1;
  if (!homogeneous || hint?.block || rows.some((entry) => hasNestedRows(entry.row))) {
    if (rows.length < 2 && !container) return null;
    return {
      key: `block:${list}|${holder}`,
      path: `${list}Html`,
      where: holder,
      priority: 1,
      count: rows.length,
      crowded: runEnd - runStart + 1 > rows.length,
      container: { list, where: holder, block: true },
      rows: rows.map((entry) => ({
        index: entry.index,
        html: doc.html.slice(entry.row.start, entry.row.end)
      })),
      edits: [{ start: first.row.start, end: last.row.end, text: `{{{cf.${list}Html}}}` }]
    };
  }

  const firstIndex = first.index;
  const inside = byIndex.get(firstIndex) ?? [];
  const within = { start: first.row.start, end: first.row.end };
  const hits: Hit[] = [];
  const ordered = inside
    .filter((candidate) => candidate.kind === "text")
    .sort((left, right) => right.text.length - left.text.length);
  for (const candidate of ordered) {
    const needles = [{ text: candidate.text, placeholder: () => `{{cf.${candidate.path}}}` }];
    hits.push(
      ...findText(first.row, needles, within),
      ...findAttrs(doc, elements(first.row), needles, within)
    );
  }
  const kept: Hit[] = [];
  for (const hit of hits) {
    if (!kept.some((other) => overlaps(hit.edit, other.edit))) kept.push(hit);
  }
  for (const candidate of inside.filter((item) => item.path === "item.url")) {
    const wanted = pathnameOf(candidate.text);
    for (const el of elements(first.row)) {
      const href = el.attrs.find((item) => item.name === "href" && item.start >= 0);
      if (!href) continue;
      const path = pathnameOf(href.value);
      if (
        wanted &&
        path === wanted &&
        !kept.some((other) => overlaps({ start: href.start, end: href.end }, other.edit))
      ) {
        kept.push({
          edit: { start: href.start, end: href.end, text: "{{cf.item.url|href}}" },
          where: `${path4(el)}@href`
        });
      }
    }
  }
  for (const candidate of inside) {
    if (candidate.kind === "asset" && candidate.assetId) {
      for (const edit of assetEdits(doc, elements(first.row), candidate.assetId, within)) {
        const text = `{{cf.${candidate.path}.src}}`;
        if (!kept.some((other) => overlaps(edit, other.edit))) {
          kept.push({ edit: { ...edit, text }, where: "asset" });
        }
      }
    } else if (
      candidate.kind === "text" &&
      candidate.path !== "item.url" &&
      isAddress(candidate.text)
    ) {
      const wanted = candidate.text.trim();
      for (const el of elements(first.row)) {
        const href = el.attrs.find((item) => item.name === "href" && item.start >= 0);
        if (
          href &&
          decodeEntities(href.value).trim() === wanted &&
          !kept.some((other) => overlaps({ start: href.start, end: href.end }, other.edit))
        ) {
          kept.push({
            edit: { start: href.start, end: href.end, text: `{{cf.${candidate.path}|href}}` },
            where: `${path4(el)}@href`
          });
        }
      }
    }
  }
  const label = ordered.find(
    (candidate) =>
      candidate.path.endsWith(".label") ||
      candidate.path.endsWith(".name") ||
      candidate.path === "item"
  );
  if (label) {
    const wantedSlug = slugOf(label.text);
    for (const el of elements(first.row)) {
      const href = el.attrs.find((item) => item.name === "href" && item.start >= 0);
      if (!href || !wantedSlug) continue;
      const raw = doc.html.slice(href.start, href.end);
      const at = raw.replace(/\/+$/, "").lastIndexOf(`/${wantedSlug}`);
      if (at === -1) continue;
      const start = href.start + at + 1;
      const end = start + wantedSlug.length;
      if (!kept.some((other) => overlaps({ start, end }, other.edit))) {
        kept.push({
          edit: { start, end, text: `{{cf.${label.path}|slug}}` },
          where: `${path4(el)}@href`
        });
      }
    }
  }
  const rowHtml = applyEdits(
    doc.html.slice(first.row.start, first.row.end),
    kept.map((hit) => ({
      start: hit.edit.start - first.row.start,
      end: hit.edit.end - first.row.start,
      text: hit.edit.text
    }))
  );
  return {
    key: `each:${list}|${where}`,
    path: list,
    where,
    priority: 1,
    count: rows.length,
    crowded: runEnd - runStart + 1 > rows.length,
    container: { list, where: holder, block: false },
    edits: [
      {
        start: spanStart,
        end: spanEnd,
        text: `<!--cf:each ${list}-->${rowHtml}<!--cf:end-->`
      }
    ]
  };
}

/**
 * A row that holds its own repeated rows, such as a strip of stories. Binding
 * only the row's own text would give every row the sample's inner list, so
 * the row is rendered as an entry instead.
 */
function hasNestedRows(row: ElementNode): boolean {
  let found = false;
  walk(row, (node) => {
    if (found || node.kind !== "el" || node === row) return;
    const kids = node.children.filter((child): child is ElementNode => child.kind === "el");
    if (
      kids.length >= 2 &&
      new Set(kids.map((kid) => sig(kid))).size === 1 &&
      !["td", "th"].includes(kids[0]?.tag ?? "") &&
      kids.every((kid) => kid.children.some((child) => child.kind === "el"))
    ) {
      found = true;
    }
  });
  return found;
}

function rowFor(leaf: ElementNode, label: string): ElementNode {
  const STOP = new Set([
    "ul",
    "ol",
    "nav",
    "section",
    "main",
    "body",
    "html",
    "article",
    "#root",
    "header",
    "footer"
  ]);
  let row = leaf;
  while (row.parent && !STOP.has(row.parent.tag)) {
    const text = normalizeText(textOfElement(row.parent));
    if (text !== label) break;
    row = row.parent;
  }
  return row;
}

function textOfElement(el: ElementNode): string {
  let out = "";
  walk(el, (node) => {
    if (node.kind === "text" && node.parent?.tag !== "script" && node.parent?.tag !== "style") {
      out += ` ${node.text}`;
    }
  });
  return out;
}

/**
 * Parts of the base page that change from page to page and are not entry
 * values this importer can bind: embedded players, and lists of links to
 * other pages the entry does not reference. They are not copied into the
 * template. Each is marked as an area for a plugin.
 */
function dynamicUnits(
  doc: Document,
  baseIndex: number,
  samples: Sample[],
  claimed: Edit[],
  soft: ReadonlySet<Edit>,
  options: {
    looksLikePage: (path: string) => boolean;
    origin: string;
    selfPaths: (sampleIndex: number) => string;
  }
): Unit[] {
  const out: Unit[] = [];
  const free = (start: number, end: number, replaceInside = false) =>
    !claimed.some(
      (edit) =>
        overlaps({ start, end }, edit) &&
        !(replaceInside && soft.has(edit) && edit.start >= start && edit.end <= end)
    ) && !out.some((unit) => unit.edits.some((edit) => overlaps({ start, end }, edit)));

  const sources = (sample: Sample): Set<string> => {
    const found = new Set<string>();
    for (const el of elements(parseHtml(sample.html).root)) {
      if (!DYNAMIC_TAGS.has(el.tag)) continue;
      found.add(attr(el, "src") ?? attr(el, "data") ?? "");
    }
    return found;
  };
  if (samples.length > 1) {
    const others = samples.filter((_, index) => index !== baseIndex).map(sources);
    for (const el of elements(doc.root)) {
      if (!DYNAMIC_TAGS.has(el.tag)) continue;
      const src = attr(el, "src") ?? attr(el, "data") ?? "";
      if (others.every((set) => set.has(src))) continue;
      if (!free(el.start, el.end)) continue;
      const kind = el.tag === "iframe" || el.tag === "video" ? "video" : "embed";
      const where = path4(el);
      const area: TemplateArea = {
        kind,
        where,
        evidence: `A ${el.tag} (${shorten(src)}) differs between sampled pages, so it was left to a plugin instead of copied.`
      };
      out.push({
        key: `area:${kind}|${where}`,
        path: "",
        where,
        priority: 0,
        area,
        edits: [
          {
            start: el.start,
            end: el.end,
            text: `<div data-flagstage-area="template:${kind}" data-flagstage-kind="${kind}"></div>`
          }
        ]
      });
    }
  }

  const self = options.selfPaths(baseIndex);
  for (const el of elements(doc.root)) {
    if (["a", "li", "p", "span", "html", "body", "head"].includes(el.tag) || insideChrome(el)) {
      continue;
    }
    const anchors: ElementNode[] = [];
    walk(el, (node) => {
      if (node.kind === "el" && node.tag === "a" && !insideChrome(node)) anchors.push(node);
    });
    if (anchors.length < 3) continue;
    const linked = anchors.filter((anchor) => {
      const href = attr(anchor, "href");
      if (!href) return false;
      const path = sameSitePath(href, options.origin);
      return path !== null && path !== self && options.looksLikePage(path);
    });
    if (linked.length < 3 || linked.length / anchors.length < 0.8) continue;
    const childCandidate = el.children.some(
      (child) =>
        child.kind === "el" &&
        child.children.some((grand) => grand.kind === "el") &&
        countAnchors(child) >= linked.length
    );
    if (childCandidate) continue;
    if (!free(el.start, el.end, true)) continue;
    const where = path4(el);
    out.push({
      key: `area:related|${where}`,
      path: "",
      where,
      priority: 0,
      area: {
        kind: "related",
        where,
        evidence: `A list of ${linked.length} links to other pages is not a reference on the entry, so it was left to a plugin instead of copied.`
      },
      edits: [
        {
          start: el.start,
          end: el.end,
          text: `<div data-flagstage-area="template:related" data-flagstage-kind="related"></div>`
        }
      ]
    });
  }
  return out;
}

function countAnchors(el: ElementNode): number {
  let count = 0;
  walk(el, (node) => {
    if (node.kind === "el" && node.tag === "a" && !insideChrome(node)) count += 1;
  });
  return count;
}

function insideChrome(el: ElementNode): boolean {
  for (let node: ElementNode | null = el; node; node = node.parent) {
    if (CHROME.has(node.tag)) return true;
    if (node.tag === "div" || node.tag === "section") {
      if (classes(node).some((name) => /nav|menu|footer|header|breadcrumb/i.test(name)))
        return true;
    }
  }
  return false;
}

function sameSitePath(href: string, origin: string): string | null {
  try {
    const url = new URL(href, origin);
    if (url.origin !== new URL(origin).origin) return null;
    return url.pathname.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
}

function shorten(value: string): string {
  return value.length > 60 ? `${value.slice(0, 57)}...` : value || "no src";
}

function pathnameOf(href: string): string | null {
  try {
    return new URL(href, "https://placeholder.invalid").pathname.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
}

function commonAncestor(nodes: ElementNode[]): ElementNode | null {
  const first = nodes[0];
  if (!first) return null;
  const chain: ElementNode[] = [];
  for (let node: ElementNode | null = first.parent; node; node = node.parent) chain.push(node);
  for (const candidate of chain) {
    const holds = nodes.every((node) => {
      for (let up: ElementNode | null = node; up; up = up.parent) {
        if (up === candidate) return true;
      }
      return false;
    });
    if (holds) return candidate.tag === "#root" ? null : candidate;
  }
  return null;
}
