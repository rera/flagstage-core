/**
 * Finding where a page's `<head>` really ends. A `</head>` that is written in
 * a comment, a script, a style, an attribute value, or a template is text, not
 * the end of the head, so a pattern for the first `</head>` puts tags in the
 * wrong place. This reads the page as a browser's tokenizer does, enough to
 * tell those apart, and treats a head with no closing tag as ending where the
 * body starts. It does not build a tree and it never throws.
 */

/** Where a page's head ends. `end` is where to insert. `after` is the first index past the `</head>` tag, equal to `end` when the head was closed implicitly. */
export type HeadSpan = { end: number; after: number };

type Token =
  | { kind: "start" | "end"; name: string; start: number; end: number }
  | { kind: "text"; start: number; end: number };

/** Elements whose content is text, not markup. `noscript` is one because a browser runs scripts. */
const RAW_TEXT = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript"
]);

/** Start tags that can sit in a head. Any other start tag after `<head>` begins the body. */
const HEAD_CONTENT = new Set([
  "base",
  "basefont",
  "bgsound",
  "link",
  "meta",
  "noframes",
  "noscript",
  "script",
  "style",
  "template",
  "title"
]);

function isSpace(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f";
}

function isLetter(char: string | undefined): boolean {
  if (char === undefined) return false;
  const code = char.charCodeAt(0) | 0x20;
  return code >= 97 && code <= 122;
}

function commentEnd(html: string, at: number): number {
  const body = at + 4;
  if (html[body] === ">") return body + 1;
  if (html.startsWith("->", body)) return body + 2;
  const close = /--!?>/g;
  close.lastIndex = body;
  const found = close.exec(html);
  return found ? found.index + found[0].length : html.length;
}

function bogusEnd(html: string, at: number): number {
  const close = html.indexOf(">", at + 1);
  return close === -1 ? html.length : close + 1;
}

/** The end of the tag whose name starts at `nameAt`, or -1 when the page ends inside it. */
function tagEnd(html: string, nameAt: number): { name: string; end: number } | null {
  const size = html.length;
  let at = nameAt;
  while (at < size && !isSpace(html[at]) && html[at] !== "/" && html[at] !== ">") at += 1;
  const name = html.slice(nameAt, at).toLowerCase();
  while (at < size) {
    const char = html[at];
    if (char === ">") return { name, end: at + 1 };
    if (isSpace(char) || char === "/") {
      at += 1;
      continue;
    }
    at += 1;
    while (at < size && !isSpace(html[at]) && html[at] !== "/" && html[at] !== ">") {
      if (html[at] === "=") break;
      at += 1;
    }
    while (isSpace(html[at])) at += 1;
    if (html[at] !== "=") continue;
    at += 1;
    while (isSpace(html[at])) at += 1;
    const quote = html[at];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, at + 1);
      if (close === -1) return null;
      at = close + 1;
    } else {
      while (at < size && !isSpace(html[at]) && html[at] !== ">") at += 1;
    }
  }
  return null;
}

/** Where the end tag of a script starts, honoring the `<!--` and `<script` escapes that hide a `</script>`. */
function scriptEnd(html: string, from: number): number {
  const marks = /<!--|-->|<script(?=[\s/>])|<\/script(?=[\s/>])/gi;
  marks.lastIndex = from;
  let escaped = false;
  let double = false;
  for (let mark = marks.exec(html); mark; mark = marks.exec(html)) {
    const text = mark[0].toLowerCase();
    if (text === "<!--") {
      const next = mark.index + 4;
      if (html[next] === ">" || html.startsWith("->", next)) {
        escaped = false;
        double = false;
      } else {
        escaped = true;
      }
    } else if (text === "-->") {
      escaped = false;
      double = false;
    } else if (text === "<script") {
      if (escaped) double = true;
    } else if (double) {
      double = false;
    } else {
      return mark.index;
    }
  }
  return html.length;
}

function rawTextEnd(html: string, name: string, from: number): number {
  if (name === "script") return scriptEnd(html, from);
  const close = new RegExp(`</${name}(?=[\\s/>])`, "gi");
  close.lastIndex = from;
  return close.exec(html)?.index ?? html.length;
}

/** Start tags, end tags, and runs of text that are not only whitespace, in order. Comments and what sits in a raw-text element or a template are not tokens. */
function* tokens(html: string): Generator<Token> {
  const size = html.length;
  let at = 0;
  let templates = 0;
  while (at < size) {
    const open = html.indexOf("<", at);
    const textEnd = open === -1 ? size : open;
    if (templates === 0 && /\S/.test(html.slice(at, textEnd))) {
      yield { kind: "text", start: at, end: textEnd };
    }
    if (open === -1) return;
    at = open;
    const next = html[at + 1];
    if (html.startsWith("<!--", at)) {
      at = commentEnd(html, at);
    } else if (next === "!" || next === "?") {
      at = bogusEnd(html, at);
    } else if (next === "/" && isLetter(html[at + 2])) {
      const tag = tagEnd(html, at + 2);
      if (!tag) return;
      if (tag.name === "template" && templates > 0) templates -= 1;
      if (templates === 0) yield { kind: "end", name: tag.name, start: at, end: tag.end };
      at = tag.end;
    } else if (next === "/") {
      at = html[at + 2] === ">" ? at + 3 : bogusEnd(html, at);
    } else if (isLetter(next)) {
      const tag = tagEnd(html, at + 1);
      if (!tag) return;
      if (templates === 0) yield { kind: "start", name: tag.name, start: at, end: tag.end };
      if (tag.name === "template") templates += 1;
      at = tag.end;
      if (tag.name === "plaintext") return;
      if (RAW_TEXT.has(tag.name)) at = rawTextEnd(html, tag.name, at);
    } else {
      if (templates === 0) yield { kind: "text", start: at, end: at + 1 };
      at += 1;
    }
  }
}

/**
 * Where the page's head ends, or null when it has no head. The head ends at
 * its own `</head>`, else where the body starts: a start tag that cannot be in
 * a head, text, or the end of the page. A `</head>` after the body has begun
 * is not a head's end, and neither is one in a comment, script, style,
 * attribute, or template.
 */
export function findHead(html: string): HeadSpan | null {
  let inHead = false;
  for (const token of tokens(html)) {
    if (token.kind === "text") return inHead ? { end: token.start, after: token.start } : null;
    if (token.kind === "start") {
      if (token.name === "head") inHead = true;
      else if (token.name !== "html" && !HEAD_CONTENT.has(token.name)) {
        return inHead ? { end: token.start, after: token.start } : null;
      }
    } else if (token.name === "head") {
      return { end: token.start, after: token.end };
    } else if (token.name === "body" || token.name === "html") {
      return inHead ? { end: token.start, after: token.start } : null;
    }
  }
  return inHead ? { end: html.length, after: html.length } : null;
}

/**
 * How far to read a page's head tags. The same as where the head ends, unless
 * the head closed implicitly, as when a stray `<div>` sits among its tags. Then
 * the author's own `</head>` still bounds the tags they wrote, so it is the
 * farther of the two. Insert at {@link findHead}'s `end`, and read to this.
 * Null when the page has no head.
 */
export function headReadEnd(html: string): number | null {
  const head = findHead(html);
  if (!head) return null;
  if (head.after !== head.end) return head.end;
  if (!/<\/head[\s/>]/i.test(html.slice(head.end))) return head.end;
  for (const token of tokens(html)) {
    if (token.kind === "end" && token.name === "head") return Math.max(head.end, token.start);
  }
  return head.end;
}

/** Where the last `</name>` tag that is real markup starts, or null when there is none. */
export function findLastEndTag(html: string, name: string): number | null {
  let found: number | null = null;
  for (const token of tokens(html)) {
    if (token.kind === "end" && token.name === name) found = token.start;
  }
  return found;
}

/** Where a tag that may load late belongs: the end of the head, else the end of the body, else null. */
export function findHeadOrBodyEnd(html: string): number | null {
  return findHead(html)?.end ?? findLastEndTag(html, "body");
}

/** Put `text` on its own line at `at`, ahead of what was there. */
export function insertAt(html: string, at: number, text: string): string {
  return `${html.slice(0, at)}${text}\n${html.slice(at)}`;
}

/** Where the page's head starts: just past its `<head>` tag. Null when the page has no head tag. */
export function findHeadStart(html: string): number | null {
  if (!findHead(html)) return null;
  for (const token of tokens(html)) {
    if (token.kind === "start" && token.name === "head") return token.end;
  }
  return null;
}

/**
 * Where the page's body starts: just past its `<body>` tag, else where the
 * body begins without one, after the head. Null when the page has neither.
 */
export function findBodyStart(html: string): number | null {
  for (const token of tokens(html)) {
    if (token.kind === "start" && token.name === "body") return token.end;
  }
  return findHead(html)?.after ?? null;
}

/** Put `text` first in the page's head, so it runs before the scripts after it. Null when the page has no head tag. */
export function insertAtHeadStart(html: string, text: string): string | null {
  const at = findHeadStart(html);
  return at === null ? null : insertAt(html, at, text);
}

/** Put `text` first in the page's body. Null when the page has no body and no head. */
export function insertAtBodyStart(html: string, text: string): string | null {
  const at = findBodyStart(html);
  return at === null ? null : insertAt(html, at, text);
}

/** Put `text` at the end of the page's head. Null when the page has no head. */
export function insertIntoHead(html: string, text: string): string | null {
  const head = findHead(html);
  return head ? insertAt(html, head.end, text) : null;
}

/**
 * Put `text` where a script or style should go in a page: the end of the head,
 * else before the body's end tag, else at the end of the page. It lands
 * exactly once, whatever the page has.
 */
export function insertIntoDocument(html: string, text: string): string {
  const at = findHeadOrBodyEnd(html);
  return at === null ? `${html}\n${text}` : insertAt(html, at, text);
}

/**
 * Where a head that the page lacks goes: after the `<html>` tag, else where the
 * first markup starts. A doctype, comment, or include before it stays first,
 * since anything ahead of the doctype puts a browser in quirks mode.
 */
function newHeadAt(html: string): number {
  const first = tokens(html).next().value;
  return first?.kind === "start" && first.name === "html"
    ? first.end
    : (first?.start ?? html.length);
}

/**
 * Put `text` at the end of the page's head. A page with no head is given one,
 * since a browser makes one anyway, so the tags are never dropped.
 */
export function insertIntoHeadOrCreate(html: string, text: string): string {
  const existing = insertIntoHead(html, text);
  if (existing !== null) return existing;
  const at = newHeadAt(html);
  if (/<!--#include\b/i.test(html.slice(0, at))) return html;
  return `${html.slice(0, at)}\n<head>\n${text}\n</head>\n${html.slice(at)}`;
}
