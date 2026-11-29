import { escapeAttr, escapeHtml, safeHref, type RenderEnv } from "./env";
import { renderEmbeddedAsset, renderEmbeddedEntry } from "./embeds";
import { isLink } from "./locale";
import type { RichTextNode } from "./types";

/**
 * Rich text to HTML.
 *
 * The node types and the HTML they become follow the reference renderer,
 * `@contentful/rich-text-html-renderer`, with two differences. Bold and
 * italic become `<strong>` and `<em>`, and a text node's line breaks become
 * `<br>`. Embedded entries and assets go to `embeds.ts`, because what they
 * become depends on the content model, which the document does not carry.
 *
 * The renderer is written here, rather than imported, so the importer has no
 * new dependency and so links and embeds can go through the page index and
 * the asset plan.
 */

const MARKS: Record<string, [string, string]> = {
  bold: ["<strong>", "</strong>"],
  italic: ["<em>", "</em>"],
  underline: ["<u>", "</u>"],
  code: ["<code>", "</code>"],
  superscript: ["<sup>", "</sup>"],
  subscript: ["<sub>", "</sub>"],
  strikethrough: ["<s>", "</s>"]
};

const BLOCKS: Record<string, string> = {
  paragraph: "p",
  "heading-1": "h1",
  "heading-2": "h2",
  "heading-3": "h3",
  "heading-4": "h4",
  "heading-5": "h5",
  "heading-6": "h6",
  "ordered-list": "ol",
  "unordered-list": "ul",
  "list-item": "li",
  blockquote: "blockquote",
  table: "table",
  "table-row": "tr",
  "table-cell": "td",
  "table-header-cell": "th"
};

export function isRichText(value: unknown): value is RichTextNode {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { nodeType?: unknown }).nodeType === "document" &&
    Array.isArray((value as { content?: unknown }).content)
  );
}

export function renderRichText(document: RichTextNode, env: RenderEnv): string {
  return children(document, env);
}

const INLINE = new Set([
  "text",
  "hyperlink",
  "entry-hyperlink",
  "asset-hyperlink",
  "embedded-entry-inline",
  "embedded-resource-inline"
]);

/** Plain text of a document, for matching sampled pages and for summaries. */
export function richTextToText(node: RichTextNode): string {
  if (node.nodeType === "text") return node.value ?? "";
  const content = node.content ?? [];
  const joiner = content.some((child) => !INLINE.has(child.nodeType)) ? " " : "";
  return content.map(richTextToText).join(joiner);
}

function children(node: RichTextNode, env: RenderEnv): string {
  return (node.content ?? []).map((child) => renderNode(child, env)).join("");
}

function renderNode(node: RichTextNode, env: RenderEnv): string {
  if (node.nodeType === "text") return renderText(node);
  const tag = BLOCKS[node.nodeType];
  if (tag) {
    const inner = children(node, env);
    if (node.nodeType === "paragraph" && inner.trim() === "") return "";
    if (node.nodeType === "table") return `<table><tbody>${inner}</tbody></table>`;
    return `<${tag}>${inner}</${tag}>`;
  }
  switch (node.nodeType) {
    case "hr":
      return "<hr>";
    case "hyperlink": {
      const uri = typeof node.data?.uri === "string" ? node.data.uri : "";
      return `<a href="${escapeAttr(safeHref(uri))}">${children(node, env)}</a>`;
    }
    case "entry-hyperlink": {
      const target = node.data?.target;
      const href = isLink(target) ? env.pages.href(target.sys.id) : undefined;
      const inner = children(node, env);
      if (!href) {
        noteMissing(env, "entry", isLink(target) ? target.sys.id : "");
        return inner;
      }
      return `<a href="${escapeAttr(href)}">${inner}</a>`;
    }
    case "asset-hyperlink": {
      const target = node.data?.target;
      const href = isLink(target) ? env.assets.url(target.sys.id) : undefined;
      const inner = children(node, env);
      if (!href) {
        noteMissing(env, "asset", isLink(target) ? target.sys.id : "");
        return inner;
      }
      return `<a href="${escapeAttr(href)}">${inner}</a>`;
    }
    case "embedded-entry-block":
    case "embedded-entry-inline": {
      const target = node.data?.target;
      const inline = node.nodeType === "embedded-entry-inline";
      if (!isLink(target)) return "";
      const entry = env.graph.entry(target.sys.id);
      if (!entry) {
        noteMissing(env, "entry", target.sys.id);
        return "";
      }
      return renderEmbeddedEntry(entry, env, inline ? "inline" : "block");
    }
    case "embedded-asset-block": {
      const target = node.data?.target;
      if (!isLink(target)) return "";
      const asset = env.graph.asset(target.sys.id);
      if (!asset) {
        noteMissing(env, "asset", target.sys.id);
        return "";
      }
      return renderEmbeddedAsset(asset, env);
    }
    default:
      env.notes.push({
        page: env.page.path,
        kind: "rich-text",
        detail: `A rich text node of type ${node.nodeType} was not rendered.`
      });
      return children(node, env);
  }
}

function noteMissing(env: RenderEnv, what: "entry" | "asset", id: string): void {
  env.notes.push({
    page: env.page.path,
    kind: "unresolved-link",
    detail: `A linked ${what}${id ? ` (${id})` : ""} is not published, so it was left out.`
  });
}

function renderText(node: RichTextNode): string {
  let html = escapeHtml(node.value ?? "").replace(/\r?\n/g, "<br>");
  for (const mark of node.marks ?? []) {
    const wrap = MARKS[mark.type];
    if (wrap) html = `${wrap[0]}${html}${wrap[1]}`;
  }
  return html;
}
