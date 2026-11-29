/**
 * A small, forgiving HTML reader for sampled public pages.
 *
 * It records the source span of every element, attribute value, and text run,
 * so a caller can edit the original markup by splicing instead of printing a
 * tree back out. That keeps everything it does not touch byte for byte. It is
 * not a full HTML5 parser. It handles void tags, raw-text tags, comments, and
 * the common implied end tags (`p`, `li`, `td`, `tr`, `option`).
 */

export type Attr = {
  name: string;
  value: string;
  /** Span of the value inside the source, without quotes. -1 when the attribute has no value. */
  start: number;
  end: number;
};

export type ElementNode = {
  kind: "el";
  tag: string;
  attrs: Attr[];
  /** Start of `<tag`. */
  start: number;
  /** End of the opening tag, after `>`. */
  openEnd: number;
  /** Start of the closing tag. Equals `end` for a void or unclosed element. */
  closeStart: number;
  end: number;
  children: Node[];
  parent: ElementNode | null;
};

export type TextNode = {
  kind: "text";
  start: number;
  end: number;
  raw: string;
  text: string;
  parent: ElementNode | null;
};

export type Node = ElementNode | TextNode;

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
const CLOSES: Record<string, string[]> = {
  li: ["li"],
  p: ["p"],
  td: ["td", "th"],
  th: ["td", "th"],
  tr: ["tr", "td", "th"],
  option: ["option"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"]
};
const CLOSES_P = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "div",
  "dl",
  "fieldset",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "main",
  "nav",
  "ol",
  "pre",
  "section",
  "table",
  "ul"
]);

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
  hellip: "\u2026",
  copy: "\u00a9"
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

export function normalizeText(value: string): string {
  return decodeEntities(value).replace(/\s+/g, " ").trim();
}

export type Document = { html: string; root: ElementNode };

export function parseHtml(html: string): Document {
  const root: ElementNode = {
    kind: "el",
    tag: "#root",
    attrs: [],
    start: 0,
    openEnd: 0,
    closeStart: html.length,
    end: html.length,
    children: [],
    parent: null
  };
  let current = root;
  let index = 0;

  const text = (from: number, to: number) => {
    if (to <= from) return;
    const raw = html.slice(from, to);
    current.children.push({
      kind: "text",
      start: from,
      end: to,
      raw,
      text: decodeEntities(raw),
      parent: current
    });
  };

  const close = (target: ElementNode, closeStart: number, end: number) => {
    while (current !== target && current.parent) {
      current.closeStart = closeStart;
      current.end = closeStart;
      current = current.parent;
    }
    target.closeStart = closeStart;
    target.end = end;
    current = target.parent ?? root;
  };

  while (index < html.length) {
    const lt = html.indexOf("<", index);
    if (lt === -1) {
      text(index, html.length);
      break;
    }
    text(index, lt);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt);
      index = end === -1 ? html.length : end + 1;
      continue;
    }
    if (html[lt + 1] === "/") {
      const end = html.indexOf(">", lt);
      const stop = end === -1 ? html.length : end + 1;
      const name = html
        .slice(lt + 2, end === -1 ? html.length : end)
        .trim()
        .toLowerCase();
      let node: ElementNode | null = current;
      while (node && node.tag !== name) node = node.parent;
      if (node && node !== root) close(node, lt, stop);
      index = stop;
      continue;
    }
    const open = readOpenTag(html, lt);
    if (!open) {
      text(lt, lt + 1);
      index = lt + 1;
      continue;
    }
    const tag = open.tag;
    const closers = CLOSES[tag];
    if (closers && closers.includes(current.tag)) {
      close(current, lt, lt);
    } else if (CLOSES_P.has(tag) && current.tag === "p") {
      close(current, lt, lt);
    }
    const el: ElementNode = {
      kind: "el",
      tag,
      attrs: open.attrs,
      start: lt,
      openEnd: open.end,
      closeStart: open.end,
      end: open.end,
      children: [],
      parent: current
    };
    current.children.push(el);
    index = open.end;
    if (VOID.has(tag) || open.selfClosing) continue;
    if (RAW.has(tag)) {
      const re = new RegExp(`</${tag}\\s*>`, "i");
      const rest = html.slice(index);
      const found = re.exec(rest);
      const bodyEnd = found ? index + found.index : html.length;
      if (bodyEnd > index) {
        el.children.push({
          kind: "text",
          start: index,
          end: bodyEnd,
          raw: html.slice(index, bodyEnd),
          text:
            tag === "script" || tag === "style"
              ? html.slice(index, bodyEnd)
              : decodeEntities(html.slice(index, bodyEnd)),
          parent: el
        });
      }
      el.closeStart = bodyEnd;
      el.end = found ? bodyEnd + found[0].length : html.length;
      index = el.end;
      continue;
    }
    current = el;
  }
  while (current !== root) {
    current.closeStart = html.length;
    current.end = html.length;
    current = current.parent ?? root;
  }
  return { html, root };
}

function readOpenTag(
  html: string,
  start: number
): { tag: string; attrs: Attr[]; end: number; selfClosing: boolean } | null {
  let i = start + 1;
  const nameStart = i;
  while (i < html.length && /[A-Za-z0-9:-]/.test(html[i] ?? "")) i += 1;
  if (i === nameStart) return null;
  const tag = html.slice(nameStart, i).toLowerCase();
  const attrs: Attr[] = [];
  let selfClosing = false;
  while (i < html.length) {
    while (i < html.length && /\s/.test(html[i] ?? "")) i += 1;
    const ch = html[i];
    if (ch === undefined) return { tag, attrs, end: html.length, selfClosing };
    if (ch === ">") return { tag, attrs, end: i + 1, selfClosing };
    if (ch === "/") {
      selfClosing = html[i + 1] === ">";
      i += 1;
      continue;
    }
    const attrStart = i;
    while (i < html.length && !/[\s=>/]/.test(html[i] ?? "")) i += 1;
    const name = html.slice(attrStart, i).toLowerCase();
    while (i < html.length && /\s/.test(html[i] ?? "")) i += 1;
    if (html[i] !== "=") {
      attrs.push({ name, value: "", start: -1, end: -1 });
      continue;
    }
    i += 1;
    while (i < html.length && /\s/.test(html[i] ?? "")) i += 1;
    const quote = html[i];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1);
      const stop = close === -1 ? html.length : close;
      attrs.push({ name, value: decodeEntities(html.slice(i + 1, stop)), start: i + 1, end: stop });
      i = close === -1 ? html.length : close + 1;
    } else {
      const valueStart = i;
      while (i < html.length && !/[\s>]/.test(html[i] ?? "")) i += 1;
      attrs.push({
        name,
        value: decodeEntities(html.slice(valueStart, i)),
        start: valueStart,
        end: i
      });
    }
  }
  return { tag, attrs, end: html.length, selfClosing };
}

export function attr(el: ElementNode, name: string): string | undefined {
  return el.attrs.find((item) => item.name === name)?.value;
}

export function classes(el: ElementNode): string[] {
  return (attr(el, "class") ?? "").split(/\s+/).filter(Boolean);
}

export function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  if (node.kind === "el") for (const child of node.children) walk(child, visit);
}

export function elements(root: ElementNode): ElementNode[] {
  const out: ElementNode[] = [];
  walk(root, (node) => {
    if (node.kind === "el" && node.tag !== "#root") out.push(node);
  });
  return out;
}

export function textOf(node: Node): string {
  if (node.kind === "text") return node.text;
  if (node.tag === "script" || node.tag === "style") return "";
  return node.children.map(textOf).join(" ");
}

/** Visible text of an element, with whitespace collapsed. */
export function visibleText(node: Node): string {
  return textOf(node).replace(/\s+/g, " ").trim();
}

export type Edit = { start: number; end: number; text: string };

/** Applies non-overlapping edits. Throws if two overlap, which would be a bug in the caller. */
export function applyEdits(html: string, edits: readonly Edit[]): string {
  const sorted = [...edits].sort((left, right) => left.start - right.start || left.end - right.end);
  let out = "";
  let cursor = 0;
  for (const edit of sorted) {
    if (edit.start < cursor) throw new Error("Overlapping edits.");
    out += html.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + html.slice(cursor);
}
