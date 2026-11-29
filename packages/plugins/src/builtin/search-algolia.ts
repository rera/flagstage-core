import { createHash } from "node:crypto";

import type { PublishContext, PublishResult } from "../types";

/** The records a build writes for a hosted provider. They are public page facts. */
export const RECORDS_PATH = "_flagstage/search/records.json";

export type SearchRecord = { objectID: string; [attribute: string]: unknown };

/** What the last successful push left in the index, so a publish sends only the difference. */
export type PushedState = {
  app: string;
  index: string;
  /** Record hash by objectID. */
  pushed: Record<string, string>;
};

export type AlgoliaSettings = {
  algoliaAppId: string;
  algoliaIndex: string;
  algoliaEndpoint: string;
  dryRun: boolean;
};

const BATCH_SIZE = 500;
const REQUEST_TIMEOUT_MS = 20_000;
const LOGGED_RECORDS = 20;
export const ALGOLIA_ENDPOINT_ERROR =
  "The Algolia endpoint is not allowed by this server. Use an Algolia origin for this app, or ask an operator to add the origin to FLAGSTAGE_ALGOLIA_ENDPOINTS.";

export function recordHash(record: SearchRecord): string {
  return createHash("sha256").update(JSON.stringify(record)).digest("hex").slice(0, 16);
}

function origin(value: string): URL | null {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.origin === "null"
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function algoliaEndpoint(
  settings: Pick<AlgoliaSettings, "algoliaAppId" | "algoliaEndpoint">,
  configured = process.env.FLAGSTAGE_ALGOLIA_ENDPOINTS ?? ""
): string | null {
  const fallback = `https://${settings.algoliaAppId}.algolia.net`;
  const candidate = origin(settings.algoliaEndpoint || fallback);
  if (!candidate) return null;
  const app = settings.algoliaAppId.toLowerCase();
  const host = candidate.hostname.toLowerCase();
  const algolia =
    candidate.protocol === "https:" &&
    candidate.port === "" &&
    (host === `${app}.algolia.net` ||
      host === `${app}-dsn.algolia.net` ||
      new RegExp(`^${app.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+\\.algolianet\\.com$`).test(
        host
      ));
  if (algolia) return candidate.origin;
  const allowed = configured
    .split(",")
    .map((item) => origin(item.trim())?.origin)
    .filter((item): item is string => Boolean(item));
  return allowed.includes(candidate.origin) ? candidate.origin : null;
}

function readState(value: unknown, app: string, index: string): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  const state = value as Partial<PushedState>;
  if (state.app !== app || state.index !== index) return {};
  if (typeof state.pushed !== "object" || state.pushed === null) return {};
  const pushed: Record<string, string> = {};
  for (const [id, hash] of Object.entries(state.pushed)) {
    if (typeof hash === "string") pushed[id] = hash;
  }
  return pushed;
}

/**
 * What a publish has to send: records that are new or changed since the last
 * push, and objectIDs the index still holds for pages that are gone, such as a
 * deleted, unpublished, or noindex page.
 */
export function planChanges(
  records: readonly SearchRecord[],
  pushed: Record<string, string>
): { upserts: SearchRecord[]; deletes: string[]; hashes: Map<string, string> } {
  const hashes = new Map(records.map((record) => [record.objectID, recordHash(record)]));
  const upserts = records.filter(
    (record) => pushed[record.objectID] !== hashes.get(record.objectID)
  );
  const deletes = Object.keys(pushed)
    .filter((id) => !hashes.has(id))
    .sort();
  return { upserts, deletes, hashes };
}

function parseRecords(bytes: Uint8Array | null): SearchRecord[] {
  if (!bytes) throw new Error(`The build did not write ${RECORDS_PATH}.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error(`${RECORDS_PATH} is not valid JSON.`);
  }
  const list = (parsed as { records?: unknown } | null)?.records;
  if (!Array.isArray(list)) throw new Error(`${RECORDS_PATH} has no records.`);
  return list.filter(
    (item): item is SearchRecord =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as SearchRecord).objectID === "string"
  );
}

async function batch(
  ctx: PublishContext<unknown>,
  url: string,
  appId: string,
  key: string,
  requests: unknown[]
): Promise<void> {
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: {
      "x-algolia-application-id": appId,
      "x-algolia-api-key": key,
      "content-type": "application/json"
    },
    body: JSON.stringify({ requests }),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (response.ok) return;
  let message = "";
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === "string") {
      message = ` ${body.message.split(key).join("[hidden]").slice(0, 200)}`;
    }
  } catch {
    message = "";
  }
  throw new Error(`Algolia answered ${response.status}.${message}`);
}

/**
 * Send the difference between the records of the snapshot that just went live
 * and what the last successful push left in the index. Progress is kept after
 * every batch, so a failed publish resumes where it stopped.
 */
export async function publishAlgoliaRecords(
  ctx: PublishContext<AlgoliaSettings>
): Promise<PublishResult> {
  const { algoliaAppId: appId, algoliaIndex: index, dryRun } = ctx.settings;
  if (!appId || !index) {
    return { error: "Enter the Algolia app ID and index name, then publish again." };
  }
  const records = parseRecords(await ctx.readFile(RECORDS_PATH));
  const pushed = readState(ctx.state, appId, index);
  const plan = planChanges(records, pushed);
  const counts = `${plan.upserts.length} to add or update, ${plan.deletes.length} to remove`;
  const endpoint = algoliaEndpoint(ctx.settings);
  if (!endpoint) return { error: ALGOLIA_ENDPOINT_ERROR };

  if (dryRun) {
    ctx.log(`Dry run for index ${index}: ${counts}. Nothing was sent.`);
    for (const record of plan.upserts.slice(0, LOGGED_RECORDS)) {
      ctx.log(`upsert ${JSON.stringify(record)}`);
    }
    if (plan.upserts.length > LOGGED_RECORDS) {
      ctx.log(`and ${plan.upserts.length - LOGGED_RECORDS} more records`);
    }
    for (const id of plan.deletes.slice(0, LOGGED_RECORDS)) ctx.log(`delete ${id}`);
    return { summary: `Dry run: ${counts}. Nothing was sent.` };
  }
  if (plan.upserts.length === 0 && plan.deletes.length === 0) {
    return {
      state: { app: appId, index, pushed } satisfies PushedState,
      summary: `The index is up to date (${records.length} records).`
    };
  }

  const key = await ctx.secret("admin_key");
  if (!key) return { error: "Enter the Algolia admin key, then publish again." };
  const url = `${endpoint}/1/indexes/${encodeURIComponent(index)}/batch`;
  const next = { ...pushed };
  let sent = 0;
  let removed = 0;
  const state = (): PushedState => ({ app: appId, index, pushed: { ...next } });
  try {
    for (let start = 0; start < plan.upserts.length; start += BATCH_SIZE) {
      const chunk = plan.upserts.slice(start, start + BATCH_SIZE);
      await batch(
        ctx,
        url,
        appId,
        key,
        chunk.map((body) => ({ action: "updateObject", body }))
      );
      for (const record of chunk) next[record.objectID] = plan.hashes.get(record.objectID) ?? "";
      sent += chunk.length;
    }
    for (let start = 0; start < plan.deletes.length; start += BATCH_SIZE) {
      const chunk = plan.deletes.slice(start, start + BATCH_SIZE);
      await batch(
        ctx,
        url,
        appId,
        key,
        chunk.map((objectID) => ({ action: "deleteObject", body: { objectID } }))
      );
      for (const id of chunk) delete next[id];
      removed += chunk.length;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The request failed.";
    return {
      state: state(),
      error: `Sent ${sent} and removed ${removed} of the records before it failed. ${detail}`
    };
  }
  return {
    state: state(),
    summary: `Added or updated ${sent} records and removed ${removed} (${records.length} in the index).`
  };
}
