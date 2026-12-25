import type { PageFetch } from "../types";
import type { ApiFetch } from "./client";
import { limitFor, parseContentfulConfig, type ContentRole, type ContentfulConfig } from "./config";
import { connect, type Connected } from "./importer";
import type { TypeAnalysis } from "./model";
import { PageIndex } from "./pages";
import { ContentGraph } from "./graph";
import { originOf } from "../site-url";

/**
 * Dry run and space inspection. Neither writes anything. Both only read: the
 * Content Types API, entry counts, a few entries per type, and the public
 * pages those entries would be published at.
 */

export type TypeSummary = {
  id: string;
  name: string;
  role: ContentRole;
  roleSource: "config" | "inferred";
  reason: string;
  /** Published entries in the space. */
  available: number;
  urlPattern: string | null;
  fields: TypeAnalysis["fields"];
  warnings: string[];
};

export type DryRunExample = {
  entryId: string;
  title: string;
  path: string | null;
  /** HTTP status of the public page, null when it was not requested or failed. */
  status: number | null;
};

export type DryRunType = TypeSummary & {
  included: true;
  limit: number | null;
  willImport: number;
  via: "sync" | "query";
  examples: DryRunExample[];
};

export type DryRunReport = {
  space: string;
  environment: string;
  locale: string;
  locales: string[];
  preview: boolean;
  publicOrigin: string;
  types: DryRunType[];
  /** Config keys that are not content types in this space. */
  unknownTypes: string[];
  totals: { pages: number; elements: number; data: number };
};

export type InspectDeps = {
  fetch?: ApiFetch;
  sleep?: (ms: number) => Promise<void>;
};

function summarize(analysis: TypeAnalysis, available: number): TypeSummary {
  return {
    id: analysis.id,
    name: analysis.name,
    role: analysis.role,
    roleSource: analysis.roleSource,
    reason: analysis.reason,
    available,
    urlPattern: analysis.urlPattern ?? null,
    fields: analysis.fields,
    warnings: analysis.warnings
  };
}

/**
 * Every content type in the space, with its inferred role, default URL
 * pattern, and published entry count. The admin form uses this to offer a
 * checklist.
 */
export async function inspectSpace(
  input: unknown,
  token: string,
  deps: InspectDeps = {}
): Promise<{ locales: Array<{ code: string; default: boolean }>; types: TypeSummary[] }> {
  const config = parseContentfulConfig({ ...(input as object), contentTypes: {} });
  const connected = await connect(config, token, deps);
  const types: TypeSummary[] = [];
  for (const analysis of connected.model.types.values()) {
    const available = await connected.client.countEntries(analysis.id);
    types.push(summarize(analysis, available));
  }
  types.sort((left, right) => (left.id < right.id ? -1 : 1));
  return {
    locales: connected.locales.map((locale) => ({ code: locale.code, default: locale.default })),
    types
  };
}

export async function dryRun(
  input: unknown,
  token: string,
  options: { sourceUrl: string; fetchPage?: PageFetch; examples?: number } & InspectDeps
): Promise<DryRunReport> {
  const config = parseContentfulConfig(input);
  const connected = await connect(config, token, options);
  const origin = (config.publicOrigin ?? originOf(options.sourceUrl).origin).replace(/\/+$/, "");
  const types: DryRunType[] = [];
  const examples = options.examples ?? Math.max(1, config.templateSamples);
  for (const id of connected.model.included) {
    const analysis = connected.model.types.get(id);
    if (!analysis) continue;
    const available = await connected.client.countEntries(id);
    const limit = limitFor(config, id);
    types.push({
      ...summarize(analysis, available),
      included: true,
      limit,
      willImport: limit === null ? available : Math.min(limit, available),
      via: config.mode !== "query" && !config.preview && limit === null ? "sync" : "query",
      examples: await exampleFor(connected, config, analysis, origin, examples, options.fetchPage)
    });
  }
  const sum = (role: ContentRole) =>
    types.filter((type) => type.role === role).reduce((total, type) => total + type.willImport, 0);
  const defaultLocale = connected.locales.find((locale) => locale.default)?.code ?? "";
  return {
    space: config.spaceId,
    environment: config.environment,
    locale: config.locale ?? defaultLocale,
    locales: connected.locales.map((locale) => locale.code),
    preview: config.preview,
    publicOrigin: origin,
    types,
    unknownTypes: connected.model.unknown,
    totals: { pages: sum("page"), elements: sum("element"), data: sum("data") }
  };
}

async function exampleFor(
  connected: Connected,
  config: ContentfulConfig,
  analysis: TypeAnalysis,
  origin: string,
  count: number,
  fetchPage: PageFetch | undefined
): Promise<DryRunExample[]> {
  const fetched = await connected.client.entries({
    contentType: analysis.id,
    max: count,
    order: config.sampleOrder === "newest" ? "-sys.createdAt,sys.id" : "sys.createdAt,sys.id",
    include: 1,
    pagination: config.pagination
  });
  const graph = new ContentGraph(connected.locales, config.locale, connected.fieldTypes);
  for (const entry of [...fetched.linked, ...fetched.entries]) graph.addEntry(entry);
  const pages = new PageIndex(graph, connected.model, config, origin);
  await pages.assign(new Map([[analysis.id, fetched.entries.map((entry) => entry.sys.id)]]));
  const out: DryRunExample[] = [];
  for (const entry of fetched.entries) {
    const resolved = graph.entry(entry.sys.id);
    const titleField = analysis.fields.title;
    const title = titleField ? resolved?.fields[titleField] : undefined;
    const path = pages.pathOf(entry.sys.id) ?? null;
    let status: number | null = null;
    if (path && fetchPage && analysis.role === "page") {
      try {
        status = (await fetchPage(`${origin}${path}`))?.status ?? null;
      } catch {
        status = null;
      }
    }
    out.push({
      entryId: entry.sys.id,
      title: typeof title === "string" ? title : "",
      path,
      status
    });
  }
  return out;
}

export function formatDryRun(report: DryRunReport): string {
  const lines = [
    `Space ${report.space} (${report.environment}), locale ${report.locale}${report.preview ? ", preview" : ""}`,
    `Public site ${report.publicOrigin}`,
    ""
  ];
  for (const type of report.types) {
    const limit = type.limit === null ? "all" : `up to ${type.limit}`;
    lines.push(
      `${type.id} (${type.role}): ${type.willImport} of ${type.available} (${limit}), read by ${type.via}`
    );
    if (type.urlPattern) lines.push(`  URL pattern ${type.urlPattern}`);
    for (const example of type.examples) {
      const status = example.status === null ? "" : ` -> ${example.status}`;
      lines.push(`  ${example.path ?? "(no path)"}${status}  ${example.title}`);
    }
    for (const warning of type.warnings) lines.push(`  ! ${warning}`);
  }
  lines.push(
    "",
    `Would import ${report.totals.pages} pages, ${report.totals.elements} blocks, and ${report.totals.data} data entries.`
  );
  for (const id of report.unknownTypes) lines.push(`! ${id} is not a content type in this space.`);
  return lines.join("\n");
}
