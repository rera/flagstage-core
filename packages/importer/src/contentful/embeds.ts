import { areaAttributes, type AreaKind, type DetectedArea } from "./areas";
import { isImage } from "./assets";
import { escapeAttr, escapeHtml, safeHref, type RenderEnv } from "./env";
import { isLink, type Resolved, type ResolvedAsset } from "./locale";
import { isRichText, renderRichText } from "./richtext";
import { renderSection } from "./sections";

/**
 * Embedded entries and assets.
 *
 * A rich text document says "put entry X here" and nothing else. What X looks
 * like is a decision of the site's front end. This module makes it from the
 * entry's fields, in three tiers:
 *
 * 1. A renderer registered for the content type (`registerEmbedRenderer`).
 * 2. Static content the model makes obvious: a table, a pull quote, a card
 *    with a title and a link, a list of links to pages.
 * 3. Anything else that looks like a widget (a video provider and ID, raw
 *    embed markup, a form, an entry with only an ID) is not rebuilt. It is
 *    written as an empty `data-flagstage-area` element carrying the entry's
 *    fields as config, and recorded as a `DetectedArea` for a plugin.
 */

export type EmbedMode = "block" | "inline";

export type EmbedRenderer = (entry: Resolved, env: RenderEnv, mode: EmbedMode) => string | null;

const registry = new Map<string, EmbedRenderer>();

/** Registers a renderer for one content type ID. A renderer that returns null falls through to the defaults. */
export function registerEmbedRenderer(contentTypeId: string, renderer: EmbedRenderer): void {
  registry.set(contentTypeId, renderer);
}

export function clearEmbedRenderers(): void {
  registry.clear();
}

export const MAX_NESTING = 4;

export function titleOf(entry: Resolved, env: RenderEnv): string {
  const field = env.model.types.get(entry.type)?.fields.title;
  const own = field ? entry.fields[field] : undefined;
  if (typeof own === "string" && own.trim()) return own.trim();
  for (const value of Object.values(entry.fields)) {
    if (typeof value === "string" && value.trim() && !value.trim().startsWith("<")) {
      return value.trim().slice(0, 200);
    }
  }
  return "";
}

function summaryOf(entry: Resolved, env: RenderEnv): string {
  const field = env.model.types.get(entry.type)?.fields.summary;
  const value = field ? entry.fields[field] : undefined;
  return typeof value === "string" ? value.trim() : "";
}

function scalarConfig(entry: Resolved): Record<string, unknown> {
  const config: Record<string, unknown> = { entryId: entry.id, contentType: entry.type };
  for (const [key, value] of Object.entries(entry.fields)) {
    if (typeof value === "string") config[key] = value.slice(0, 500);
    else if (typeof value === "number" || typeof value === "boolean") config[key] = value;
    else if (value && typeof value === "object" && !Array.isArray(value) && !isLink(value)) {
      const flat: Record<string, unknown> = {};
      for (const [inner, item] of Object.entries(value)) {
        if (["string", "number", "boolean"].includes(typeof item)) flat[inner] = item;
      }
      if (Object.keys(flat).length > 0) config[key] = flat;
    }
  }
  return config;
}

export function widget(
  entry: Resolved,
  env: RenderEnv,
  kind: AreaKind,
  evidence: string,
  inner = "",
  tag: "div" | "span" = "div",
  extra: Record<string, unknown> = {}
): string {
  const area: DetectedArea = {
    id: `${kind}:${entry.id}`,
    kind,
    origin: "entry",
    contentType: entry.type,
    entryId: entry.id,
    page: env.page.path,
    evidence,
    config: { ...scalarConfig(entry), ...extra }
  };
  env.areas.add(area);
  return `<${tag} ${areaAttributes(area)}>${inner}</${tag}>`;
}

function link(href: string | undefined, text: string): string {
  if (!href) return escapeHtml(text);
  return `<a href="${escapeAttr(href)}">${escapeHtml(text)}</a>`;
}

export function renderEmbeddedAsset(asset: ResolvedAsset, env: RenderEnv): string {
  const url = env.assets.url(asset.id);
  if (!url) {
    env.notes.push({
      page: env.page.path,
      kind: "unresolved-link",
      detail: `An embedded asset (${asset.id}) has no file, so it was left out.`
    });
    return "";
  }
  const type = asset.file?.contentType ?? "";
  const label = asset.title || asset.file?.fileName || "Download";
  if (isImage(asset)) {
    const image = asset.file?.details?.image;
    const srcset = env.assets.srcset(asset.id);
    const size =
      image?.width && image.height ? ` width="${image.width}" height="${image.height}"` : "";
    return `<figure><img src="${escapeAttr(url)}"${srcset ? ` srcset="${escapeAttr(srcset)}" sizes="(min-width: 960px) 960px, 100vw"` : ""} alt="${escapeAttr(asset.description || asset.title)}"${size} loading="lazy"></figure>`;
  }
  if (type.startsWith("video/")) {
    return `<figure><video controls preload="metadata" src="${escapeAttr(url)}"></video></figure>`;
  }
  if (type.startsWith("audio/")) {
    return `<figure><audio controls preload="metadata" src="${escapeAttr(url)}"></audio></figure>`;
  }
  return `<p><a href="${escapeAttr(url)}">${escapeHtml(label)}</a></p>`;
}

export function renderEmbeddedEntry(entry: Resolved, env: RenderEnv, mode: EmbedMode): string {
  if (env.stack.includes(entry.id) || env.stack.length >= MAX_NESTING) {
    env.notes.push({
      page: env.page.path,
      kind: "embed",
      detail: `An embedded ${entry.type} (${entry.id}) is nested too deeply or loops, so it was left out.`
    });
    return "";
  }
  const nested: RenderEnv = { ...env, stack: [...env.stack, entry.id] };
  const custom = registry.get(entry.type)?.(entry, nested, mode);
  if (custom !== null && custom !== undefined) return custom;
  if (mode === "block") {
    const derived = nested.embedTemplate?.(entry, nested);
    if (derived !== null && derived !== undefined) return derived;
  }
  if (mode === "inline") return renderInline(entry, nested);
  return renderBlock(entry, nested);
}

function renderInline(entry: Resolved, env: RenderEnv): string {
  const analysis = env.model.types.get(entry.type);
  const title = titleOf(entry, env);
  if (analysis?.role === "page") return link(env.pages.href(entry.id), title || entry.id);
  return escapeHtml(title);
}

function isHtmlish(value: unknown): value is string {
  return (
    typeof value === "string" && /<\/?[a-z][\s\S]*>/i.test(value) && value.trim().startsWith("<")
  );
}

function tableRows(value: unknown): string[][] | null {
  const source =
    value && typeof value === "object" && !Array.isArray(value)
      ? ((value as Record<string, unknown>).tableData ??
        (value as Record<string, unknown>).rows ??
        (value as Record<string, unknown>).data)
      : value;
  if (!Array.isArray(source) || source.length === 0) return null;
  if (!source.every((row) => Array.isArray(row))) return null;
  return source.map((row) => (row as unknown[]).map((cell) => String(cell ?? "")));
}

function renderBlock(entry: Resolved, env: RenderEnv): string {
  const analysis = env.model.types.get(entry.type);
  const fields = Object.entries(entry.fields);

  if (analysis?.role === "page") return linkCard(entry, env);

  for (const [, value] of fields) {
    const rows = tableRows(value);
    if (rows && (/table/i.test(entry.type) || !Array.isArray(value))) {
      const [head, ...rest] = rows;
      const header = head
        ? `<thead><tr>${head.map((cell) => `<th>${escapeHtml(cell)}</th>`).join("")}</tr></thead>`
        : "";
      const body = rest
        .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
        .join("");
      return `<table>${header}<tbody>${body}</tbody></table>`;
    }
  }

  if (/quote/i.test(entry.type)) {
    const text = firstString(entry, ["quote", "text", "body", "content", "pullquote"]);
    if (text) {
      const credit = firstString(entry, ["attribution", "author", "source", "credit", "name"]);
      return `<blockquote><p>${escapeHtml(text)}</p>${credit ? `<footer>${escapeHtml(credit)}</footer>` : ""}</blockquote>`;
    }
  }

  const section = renderSection(entry, env);
  if (section !== null) return section;

  const provider = firstString(entry, ["provider", "platform"]);
  const videoId = firstString(entry, ["id", "videoId", "video_id"]);
  if (provider && videoId) {
    return widget(entry, env, "video", `A ${provider} video (${videoId}) is embedded.`, "", "div", {
      provider,
      id: videoId
    });
  }

  for (const [key, value] of fields) {
    if (
      isHtmlish(value) &&
      (/embed|html|code|script|markup|iframe/i.test(key) || /embed/i.test(entry.type))
    ) {
      return widget(
        entry,
        env,
        /script/i.test(value) ? "consent-script" : "embed",
        `An embedded ${entry.type} carries its own markup.`,
        value
      );
    }
  }

  if (/form/i.test(entry.type)) {
    return widget(entry, env, "form", `A ${entry.type} form is embedded.`);
  }

  const identifier = fields.find(
    ([key, value]) => /(^|[a-z])id$/i.test(key) && typeof value === "string"
  );
  const hasContent = fields.some(([, value]) => isLink(value) || isRichText(value));
  if (identifier && !hasContent && /promo|widget|integration/i.test(entry.type)) {
    return widget(
      entry,
      env,
      "promo",
      `An embedded ${analysis?.name ?? entry.type} shows content looked up by ${identifier[0]} on another service.`
    );
  }

  const related = relatedList(entry, env);
  if (related) return related;

  const card = renderCard(entry, env);
  if (card) return card;

  return widget(
    entry,
    env,
    /promo|widget|integration/i.test(entry.type) ? "promo" : "embed",
    `An embedded ${analysis?.name ?? entry.type} has no content a static page can show.`
  );
}

/** A page shown inside another page is a link to it, not a copy of it. */
function linkCard(entry: Resolved, env: RenderEnv): string {
  const title = titleOf(entry, env);
  const summary = summaryOf(entry, env);
  return `<article class="cf-link-card">${link(env.pages.href(entry.id), title || entry.id)}${summary ? `<p>${escapeHtml(summary)}</p>` : ""}</article>`;
}

function firstString(entry: Resolved, ids: readonly string[]): string {
  for (const id of ids) {
    const key = Object.keys(entry.fields).find((field) => field.toLowerCase() === id.toLowerCase());
    const value = key ? entry.fields[key] : undefined;
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** A list of links to pages, read from explicit reference fields. The importer does not choose or rank. */
function relatedList(entry: Resolved, env: RenderEnv): string | null {
  const analysis = env.model.types.get(entry.type);
  if (!analysis) return null;
  const lists: Array<{ field: string; ids: string[] }> = [];
  for (const reference of analysis.references) {
    if (reference.kind !== "entry" || !reference.many) continue;
    const value = entry.fields[reference.fieldId];
    if (!Array.isArray(value)) continue;
    const ids = value.filter(isLink).map((item) => item.sys.id);
    const pageIds = ids.filter((id) => {
      const target = env.graph.entry(id);
      return target && env.model.types.get(target.type)?.role === "page";
    });
    if (pageIds.length > 0) lists.push({ field: reference.fieldId, ids: pageIds });
  }
  if (lists.length === 0) return null;
  const items = lists.flatMap((list) => list.ids);
  const headline = titleOf(entry, env);
  const list = items
    .map((id) => {
      const target = env.graph.entry(id);
      if (!target) return "";
      return `<li>${link(env.pages.href(id), titleOf(target, env) || id)}</li>`;
    })
    .join("");
  const area: DetectedArea = {
    id: `related:${entry.id}`,
    kind: "related",
    origin: "entry",
    contentType: entry.type,
    entryId: entry.id,
    page: env.page.path,
    evidence: `${analysis.name} lists ${items.length} pages by reference.`,
    config: { entryId: entry.id, fields: lists.map((item) => item.field), items }
  };
  env.areas.add(area);
  return `<aside ${areaAttributes(area)}>${headline ? `<h2>${escapeHtml(headline)}</h2>` : ""}<ul>${list}</ul></aside>`;
}

function renderCard(entry: Resolved, env: RenderEnv): string | null {
  const analysis = env.model.types.get(entry.type);
  const title = titleOf(entry, env);
  const summary = summaryOf(entry, env);
  const used = new Set<string>(
    [analysis?.fields.title, analysis?.fields.summary].filter((id): id is string => Boolean(id))
  );
  let href: string | undefined;
  let image = "";
  const rich: string[] = [];
  const other: string[] = [];
  for (const [key, value] of Object.entries(entry.fields)) {
    if (used.has(key)) continue;
    if (isLink(value) && value.sys.linkType === "Entry" && !href) {
      const target = env.graph.entry(value.sys.id);
      if (target && env.model.types.get(target.type)?.role === "page") {
        href = env.pages.href(value.sys.id);
      }
    } else if (isLink(value) && value.sys.linkType === "Asset" && !image) {
      const asset = env.graph.asset(value.sys.id);
      const url = asset && isImage(asset) ? env.assets.url(asset.id) : undefined;
      if (asset && url) {
        image = `<img src="${escapeAttr(url)}" alt="${escapeAttr(asset.description || asset.title)}" loading="lazy">`;
      }
    } else if (typeof value === "string" && /^(externallink|url|href|link)$/i.test(key)) {
      if (!href) href = safeHref(value);
    } else if (isRichText(value)) {
      rich.push(renderRichText(value, env));
    } else if (
      typeof value === "string" &&
      value.trim() &&
      (/\s/.test(value.trim()) || value.trim().length > 40) &&
      !/^(linktext|cta|buttontext|label)$/i.test(key) &&
      !value.trim().startsWith("<") &&
      !/^https?:\/\//.test(value.trim())
    ) {
      const text = escapeHtml(value.trim());
      other.push(/quote/i.test(key) ? `<blockquote><p>${text}</p></blockquote>` : `<p>${text}</p>`);
    }
  }
  const linkText = firstString(entry, ["linktext", "cta", "buttontext", "label"]);
  const nested: string[] = [];
  for (const value of Object.values(entry.fields)) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      if (!isLink(item) || item.sys.linkType !== "Entry") continue;
      const target = env.graph.entry(item.sys.id);
      if (target) nested.push(renderEmbeddedEntry(target, env, "block"));
    }
  }
  if (!title && rich.length === 0 && !summary && other.length === 0 && nested.length === 0) {
    return null;
  }
  const heading = title ? `<h3>${escapeHtml(title)}</h3>` : "";
  const text = summary ? `<p>${escapeHtml(summary)}</p>` : "";
  const action = href
    ? `<p><a href="${escapeAttr(href)}">${escapeHtml(linkText || "Read more")}</a></p>`
    : "";
  return `<aside class="cf-card">${image}${heading}${text}${other.join("")}${rich.join("")}${nested.join("")}${action}</aside>`;
}
