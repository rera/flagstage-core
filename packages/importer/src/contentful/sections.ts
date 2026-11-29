import { escapeAttr, escapeHtml, safeHref, type RenderEnv } from "./env";
import { renderEmbeddedEntry, titleOf, widget } from "./embeds";
import { isLink, type Resolved } from "./locale";
import { isRichText, renderRichText } from "./richtext";

/**
 * Page sections whose content is a list of small objects: quick links and
 * sub-navigation, FAQ and accordion items, timeline steps, and form fields.
 * Also sections that hold other entries as tabs or as a grid of cards.
 *
 * Contentful has no schema for these, so they are recognised by shape and
 * name: an Object field holding rows with a label and an address is a list of
 * links, rows with a question and an answer in a type or field named like an
 * accordion are a FAQ, and so on. Nothing here names a customer's types. A
 * site that wants other markup edits the page template or registers an embed
 * renderer, which runs first.
 */

type Row = Record<string, string>;

const HREF = ["href", "url", "link", "path", "externallink"];
const LABEL = ["label", "text", "title", "name", "linktext"];
const QUESTION = ["q", "question", "title", "heading", "term", "label", "name"];
const ANSWER = ["a", "answer", "body", "text", "description", "content", "summary"];
const WHEN = ["year", "date", "when", "time", "period"];

function pick(row: Row, ids: readonly string[]): string {
  for (const id of ids) {
    const key = Object.keys(row).find((name) => name.toLowerCase() === id);
    const value = key ? row[key] : undefined;
    if (value?.trim()) return value.trim();
  }
  return "";
}

function scalar(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

export function rowsOf(value: unknown): Row[] | null {
  const source =
    Array.isArray(value) || !value || typeof value !== "object" || isLink(value)
      ? value
      : Object.values(value as Record<string, unknown>).find(Array.isArray);
  if (!Array.isArray(source) || source.length === 0) return null;
  const rows: Row[] = [];
  for (const item of source) {
    if (!item || typeof item !== "object" || Array.isArray(item) || isLink(item)) return null;
    const row: Row = {};
    for (const [key, inner] of Object.entries(item as Record<string, unknown>)) {
      const text = scalar(inner);
      if (text !== null) row[key] = text;
    }
    if (Object.keys(row).length === 0) return null;
    rows.push(row);
  }
  return rows;
}

type Shape = { field: string; rows: Row[]; kind: "links" | "faq" | "timeline" | "form" };

function shapeOf(entry: Resolved): Shape | null {
  for (const [field, value] of Object.entries(entry.fields)) {
    const rows = rowsOf(value);
    if (!rows) continue;
    const name = `${entry.type} ${field}`;
    if (/form/i.test(entry.type) && rows.every((row) => pick(row, ["name", "id", "label"]))) {
      return { field, rows, kind: "form" };
    }
    if (rows.every((row) => pick(row, LABEL) && pick(row, HREF))) {
      return { field, rows, kind: "links" };
    }
    if (
      /timeline|history|milestone|step/i.test(name) &&
      rows.every((row) => pick(row, WHEN) || pick(row, QUESTION))
    ) {
      return { field, rows, kind: "timeline" };
    }
    if (
      /accordion|faq|collaps|disclos|question/i.test(name) &&
      rows.every((row) => pick(row, QUESTION) && pick(row, ANSWER))
    ) {
      return { field, rows, kind: "faq" };
    }
  }
  return null;
}

function richOf(entry: Resolved, env: RenderEnv): string {
  return Object.values(entry.fields)
    .filter(isRichText)
    .map((value) => renderRichText(value, env))
    .join("");
}

function heading(entry: Resolved, env: RenderEnv, level = 2): string {
  const title = titleOf(entry, env);
  return title ? `<h${level}>${escapeHtml(title)}</h${level}>` : "";
}

function links(entry: Resolved, shape: Shape, env: RenderEnv): string {
  const label = titleOf(entry, env);
  const items = shape.rows
    .map(
      (row) =>
        `<li><a href="${escapeAttr(safeHref(pick(row, HREF)))}">${escapeHtml(pick(row, LABEL))}</a></li>`
    )
    .join("");
  return `<nav class="cf-links"${label ? ` aria-label="${escapeAttr(label)}"` : ""}><ul>${items}</ul></nav>`;
}

function faq(entry: Resolved, shape: Shape, env: RenderEnv): string {
  const items = shape.rows
    .map(
      (row) =>
        `<details><summary>${escapeHtml(pick(row, QUESTION))}</summary><p>${escapeHtml(pick(row, ANSWER))}</p></details>`
    )
    .join("");
  return `<section class="cf-faq">${heading(entry, env)}${items}${richOf(entry, env)}</section>`;
}

function timeline(entry: Resolved, shape: Shape, env: RenderEnv): string {
  const items = shape.rows
    .map((row) => {
      const when = pick(row, WHEN);
      const title = pick(
        row,
        QUESTION.filter((id) => !WHEN.includes(id))
      );
      const text = pick(row, ANSWER);
      return `<li>${when ? `<strong class="cf-when">${escapeHtml(when)}</strong> ` : ""}${title ? `<span class="cf-step">${escapeHtml(title)}</span>` : ""}${text ? `<p>${escapeHtml(text)}</p>` : ""}</li>`;
    })
    .join("");
  return `<section class="cf-timeline">${heading(entry, env)}<ol>${items}</ol>${richOf(entry, env)}</section>`;
}

const INPUT_TYPES = new Set([
  "text",
  "email",
  "tel",
  "url",
  "number",
  "date",
  "checkbox",
  "password"
]);

export function formKeyOf(entry: Resolved): string {
  return `entry-${entry.id}`.replace(/[^A-Za-z0-9._~-]/g, "-");
}

function form(entry: Resolved, shape: Shape, env: RenderEnv, withHeading = true): string | null {
  const sink = env.forms;
  if (!sink) return null;
  const key = formKeyOf(entry);
  const title = titleOf(entry, env);
  sink.add({ formKey: key, name: title || entry.type, page: env.page.path });
  const fields = shape.rows
    .map((row) => {
      const name = pick(row, ["name", "id", "label"]).replace(/[^A-Za-z0-9_.-]/g, "_");
      if (!name || name === "website") return "";
      const label = pick(row, ["label", "title", "name"]);
      const kind = pick(row, ["type", "kind", "inputtype"]).toLowerCase();
      const required = /^(true|yes|1)$/i.test(pick(row, ["required"])) ? " required" : "";
      const options = pick(row, ["options", "choices", "values"])
        .split(/\s*[|;]\s*/)
        .filter(Boolean);
      const text = escapeHtml(label || name);
      if (kind === "textarea") {
        return `<label>${text} <textarea name="${escapeAttr(name)}"${required}></textarea></label>`;
      }
      if ((kind === "select" || kind === "radio") && options.length > 0) {
        const list = options.map((option) => `<option>${escapeHtml(option)}</option>`).join("");
        return `<label>${text} <select name="${escapeAttr(name)}"${required}>${list}</select></label>`;
      }
      const type = INPUT_TYPES.has(kind) ? kind : "text";
      return `<label>${text} <input type="${type}" name="${escapeAttr(name)}"${required}></label>`;
    })
    .join("");
  const own: Row = {};
  for (const [key, value] of Object.entries(entry.fields)) {
    const text = scalar(value);
    if (text !== null) own[key] = text;
  }
  const button = pick(own, ["submittext", "buttontext", "submitlabel", "cta"]);
  return `<form method="post" action="${escapeAttr(sink.action(key))}" class="cf-form" data-flagstage-form="${escapeAttr(key)}">${withHeading ? heading(entry, env) : ""}${fields}<input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-10000px">${richOf(entry, env)}<button type="submit">${escapeHtml(button || "Send")}</button></form>`;
}

function nestedEntries(entry: Resolved, env: RenderEnv): Resolved[] {
  const out: Resolved[] = [];
  for (const value of Object.values(entry.fields)) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      if (!isLink(item) || item.sys.linkType !== "Entry") continue;
      const target = env.graph.entry(item.sys.id);
      if (target) out.push(target);
    }
  }
  return out;
}

/** Entries as tabs. Every panel is on the page, so it reads without a script, and the tab row links to each. */
function tabs(entry: Resolved, env: RenderEnv, nested: Resolved[]): string {
  const ids = nested.map((_, index) =>
    `tab-${entry.id}-${index + 1}`.replace(/[^A-Za-z0-9_-]/g, "-")
  );
  const row = nested
    .map(
      (target, index) =>
        `<li><a href="#${ids[index]}">${escapeHtml(titleOf(target, env) || `Tab ${index + 1}`)}</a></li>`
    )
    .join("");
  const panels = nested
    .map(
      (target, index) =>
        `<section id="${ids[index]}" class="cf-tab-panel">${renderEmbeddedEntry(target, env, "block")}</section>`
    )
    .join("");
  return `<section class="cf-tabs">${heading(entry, env)}<nav aria-label="${escapeAttr(titleOf(entry, env) || "Tabs")}"><ol>${row}</ol></nav>${panels}</section>`;
}

function cards(entry: Resolved, env: RenderEnv, nested: Resolved[]): string {
  const inner = nested.map((target) => renderEmbeddedEntry(target, env, "block")).join("");
  return `<section class="cf-cards">${heading(entry, env)}<div class="cf-card-grid">${inner}</div>${richOf(entry, env)}</section>`;
}

/**
 * A block that says "list the newest items of this kind here". The importer does not build the
 * list. It leaves an area that carries what the entry asked for, for the plugin that does.
 */
function collection(entry: Resolved, env: RenderEnv): string {
  const title = titleOf(entry, env);
  return widget(
    entry,
    env,
    "listing",
    `${title || entry.type} asks for a list of entries, which the importer does not build.`,
    title ? `<h2>${escapeHtml(title)}</h2>` : ""
  );
}

export function isFormEntry(entry: Resolved): boolean {
  return shapeOf(entry)?.kind === "form";
}

/** The generated form for an entry that describes one, or null. A template keeps its own wrapper and shows this inside it. */
export function renderForm(entry: Resolved, env: RenderEnv): string | null {
  const shape = shapeOf(entry);
  return shape?.kind === "form" ? form(entry, shape, env, false) : null;
}

/** Returns null when the entry is not a section this module knows. The caller falls back to its card or area. */
export function renderSection(entry: Resolved, env: RenderEnv): string | null {
  const shape = shapeOf(entry);
  if (shape?.kind === "links") return links(entry, shape, env);
  if (shape?.kind === "faq") return faq(entry, shape, env);
  if (shape?.kind === "timeline") return timeline(entry, shape, env);
  if (shape?.kind === "form") return form(entry, shape, env);
  const nested = nestedEntries(entry, env);
  if (nested.length === 0) {
    return /collection|listing|feed/i.test(entry.type) && !shape ? collection(entry, env) : null;
  }
  if (/^tabs?([A-Z_]|$)|Tabs?$|[Tt]abbed/.test(entry.type)) return tabs(entry, env, nested);
  if (/cards$|grid|gallery|carousel|strip/i.test(entry.type)) return cards(entry, env, nested);
  return null;
}
