import type { ApiFetch } from "../client";
import type { Asset, Entry, Link } from "../types";
import { FIXTURE_ENV, FIXTURE_SPACE, type FixtureSpace } from "./space";

/**
 * An in-memory stand-in for the Content Delivery API, for tests and the
 * end-to-end server. It answers the endpoints the importer calls, in the shape
 * the real API uses: `locale=*` entries, `includes`, offset and cursor
 * pagination, `sys.id[in]`, and the Sync API with delta tokens and deletions.
 * It refuses requests without the right bearer token.
 *
 * It is written from the API reference, not recorded from a space, so it is
 * only as faithful as the reference.
 */

export type MockOptions = {
  token?: string;
  /** Answer 429 for this many requests before serving. */
  rateLimit?: number;
  /** Serve cursor pagination. When false the mock ignores `cursor=true`, like an older space. */
  cursor?: boolean;
  /** Fail a response with the "too big" error when a page asks for more than this many items. */
  maxItems?: number;
};

type Change = { seq: number; kind: "upsert" | "delete"; target: "Entry" | "Asset"; id: string };

export class MockContentful {
  readonly entries = new Map<string, Entry>();
  readonly assets = new Map<string, Asset>();
  readonly requests: Array<{ url: string; authorization: string | null }> = [];
  private readonly changes: Change[] = [];
  private seq = 1;
  private limited: number;
  readonly token: string;
  private readonly cursorEnabled: boolean;
  private readonly maxItems: number;

  constructor(
    readonly space: FixtureSpace,
    options: MockOptions = {}
  ) {
    this.token = options.token ?? "mock-token-not-a-real-secret";
    this.limited = options.rateLimit ?? 0;
    this.cursorEnabled = options.cursor ?? true;
    this.maxItems = options.maxItems ?? Infinity;
    for (const entry of space.entries) this.entries.set(entry.sys.id, entry);
    for (const asset of space.assets) this.assets.set(asset.sys.id, asset);
  }

  upsertEntry(entry: Entry): void {
    this.entries.set(entry.sys.id, entry);
    this.seq += 1;
    this.changes.push({ seq: this.seq, kind: "upsert", target: "Entry", id: entry.sys.id });
  }

  upsertAsset(asset: Asset): void {
    this.assets.set(asset.sys.id, asset);
    this.seq += 1;
    this.changes.push({ seq: this.seq, kind: "upsert", target: "Asset", id: asset.sys.id });
  }

  deleteEntry(id: string): void {
    this.entries.delete(id);
    this.seq += 1;
    this.changes.push({ seq: this.seq, kind: "delete", target: "Entry", id });
  }

  readonly fetch: ApiFetch = async (rawUrl, init) => {
    const url = new URL(rawUrl);
    const authorization = init.headers.authorization ?? null;
    this.requests.push({ url: rawUrl, authorization });
    if (authorization !== `Bearer ${this.token}`) {
      return json(401, {
        sys: { type: "Error", id: "AccessTokenInvalid" },
        message: "The access token you sent could not be found or is invalid."
      });
    }
    if (this.limited > 0) {
      this.limited -= 1;
      return json(
        429,
        { sys: { type: "Error", id: "RateLimitExceeded" } },
        { "x-contentful-ratelimit-reset": "1" }
      );
    }
    const base = `/spaces/${FIXTURE_SPACE}/environments/${FIXTURE_ENV}`;
    if (
      !url.pathname.startsWith(base) &&
      !url.pathname.startsWith(`/spaces/${FIXTURE_SPACE}/sync`)
    ) {
      return json(404, {
        sys: { type: "Error", id: "NotFound" },
        message: "The resource could not be found."
      });
    }
    const route =
      url.pathname.slice(base.length) || url.pathname.replace(`/spaces/${FIXTURE_SPACE}`, "");
    const q = url.searchParams;
    if (route === "/locales") {
      return json(200, collection(this.space.locales));
    }
    if (route === "/content_types") {
      const skip = Number(q.get("skip") ?? 0);
      const limit = Number(q.get("limit") ?? 100);
      return json(
        200,
        collection(this.space.contentTypes.slice(skip, skip + limit), {
          skip,
          limit,
          total: this.space.contentTypes.length
        })
      );
    }
    if (route === "/entries") return this.entriesRoute(q);
    if (route === "/assets") {
      const ids = (q.get("sys.id[in]") ?? "").split(",").filter(Boolean);
      const items = ids.flatMap((id) => {
        const asset = this.assets.get(id);
        return asset ? [asset] : [];
      });
      return json(200, collection(items, { skip: 0, limit: ids.length, total: items.length }));
    }
    if (route === "/sync") return this.syncRoute(q);
    return json(404, {
      sys: { type: "Error", id: "NotFound" },
      message: "The resource could not be found."
    });
  };

  private entriesRoute(q: URLSearchParams) {
    let items = [...this.entries.values()];
    const type = q.get("content_type");
    if (type) items = items.filter((entry) => entry.sys.contentType?.sys.id === type);
    const ids = q.get("sys.id[in]");
    if (ids) {
      const wanted = new Set(ids.split(","));
      items = items.filter((entry) => wanted.has(entry.sys.id));
    }
    const order = q.get("order");
    if (order) {
      const keys = order.split(",");
      items.sort((left, right) => {
        for (const key of keys) {
          const desc = key.startsWith("-");
          const name = desc ? key.slice(1) : key;
          const a = name === "sys.id" ? left.sys.id : (left.sys.createdAt ?? "");
          const b = name === "sys.id" ? right.sys.id : (right.sys.createdAt ?? "");
          if (a !== b) return (a < b ? -1 : 1) * (desc ? -1 : 1);
        }
        return 0;
      });
    }
    const limit = Number(q.get("limit") ?? 100);
    if (limit > this.maxItems) {
      return json(400, {
        sys: { type: "Error", id: "BadRequest" },
        message: "Response size too big. Maximum allowed response size: 7340032B."
      });
    }
    const wantsCursor = q.get("cursor") === "true" || q.has("pageNext");
    let skip = Number(q.get("skip") ?? 0);
    if (q.has("pageNext"))
      skip = Number(Buffer.from(q.get("pageNext") ?? "", "base64url").toString("utf8"));
    const page = items.slice(skip, skip + limit);
    const include = Number(q.get("include") ?? 1);
    const includes = this.resolve(page, include);
    if (wantsCursor && this.cursorEnabled) {
      const next = skip + limit < items.length ? skip + limit : null;
      return json(200, {
        sys: { type: "Array" },
        limit,
        items: page,
        includes,
        pages:
          next === null
            ? {}
            : {
                next: `/spaces/${FIXTURE_SPACE}/environments/${FIXTURE_ENV}/entries?pageNext=${Buffer.from(String(next)).toString("base64url")}`
              }
      });
    }
    return json(200, {
      sys: { type: "Array" },
      total: items.length,
      skip,
      limit,
      items: page,
      includes
    });
  }

  private resolve(items: Entry[], depth: number): { Entry: Entry[]; Asset: Asset[] } {
    const have = new Set(items.map((entry) => entry.sys.id));
    const entries = new Map<string, Entry>();
    const assets = new Map<string, Asset>();
    let frontier = items;
    for (let level = 0; level < depth; level += 1) {
      const next: Entry[] = [];
      for (const entry of frontier) {
        for (const target of linksOf(entry)) {
          if (target.sys.linkType === "Asset") {
            const asset = this.assets.get(target.sys.id);
            if (asset) assets.set(asset.sys.id, asset);
          } else if (!have.has(target.sys.id) && !entries.has(target.sys.id)) {
            const found = this.entries.get(target.sys.id);
            if (found) {
              entries.set(found.sys.id, found);
              next.push(found);
            }
          }
        }
      }
      frontier = next;
    }
    return { Entry: [...entries.values()], Asset: [...assets.values()] };
  }

  private syncRoute(q: URLSearchParams) {
    const limit = Number(q.get("limit") ?? 100);
    let state: { type: string; contentType: string | null; since: number; offset: number };
    if (q.has("sync_token")) {
      state = JSON.parse(Buffer.from(q.get("sync_token") ?? "", "base64url").toString("utf8"));
    } else {
      state = {
        type: q.get("type") ?? "all",
        contentType: q.get("content_type"),
        since: 0,
        offset: 0
      };
    }
    const pageLimit = state.offset > 0 ? Number(q.get("limit") ?? 100) : limit;
    const all: unknown[] = [];
    const initial = state.since === 0;
    const matchesType = (target: "Entry" | "Asset", kind: "upsert" | "delete") => {
      if (state.type === "all") return true;
      if (kind === "delete") {
        return (
          state.type === "Deletion" ||
          state.type === (target === "Entry" ? "DeletedEntry" : "DeletedAsset")
        );
      }
      return state.type === target;
    };
    if (initial && state.type !== "Deletion") {
      if (state.type === "all" || state.type === "Entry") {
        for (const entry of this.entries.values()) {
          if (state.contentType && entry.sys.contentType?.sys.id !== state.contentType) continue;
          all.push(withType(entry, "Entry"));
        }
      }
      if (state.type === "all" || state.type === "Asset") {
        for (const asset of this.assets.values()) all.push(withType(asset, "Asset"));
      }
    }
    if (!initial) {
      const latest = new Map<string, Change>();
      for (const change of this.changes) {
        if (change.seq > state.since) latest.set(`${change.target}:${change.id}`, change);
      }
      for (const change of latest.values()) {
        if (!matchesType(change.target, change.kind)) continue;
        if (change.kind === "delete") {
          all.push({
            sys: {
              id: change.id,
              type: change.target === "Entry" ? "DeletedEntry" : "DeletedAsset"
            }
          });
          continue;
        }
        const entry =
          change.target === "Entry" ? this.entries.get(change.id) : this.assets.get(change.id);
        if (!entry) continue;
        if (
          change.target === "Entry" &&
          state.contentType &&
          (entry as Entry).sys.contentType?.sys.id !== state.contentType
        )
          continue;
        all.push(entry);
      }
    }
    const page = all.slice(state.offset, state.offset + pageLimit);
    const nextOffset = state.offset + pageLimit;
    if (nextOffset < all.length) {
      const token = Buffer.from(
        JSON.stringify({ ...state, offset: nextOffset, since: state.since })
      ).toString("base64url");
      return json(200, {
        sys: { type: "Array" },
        items: page,
        nextPageUrl: `https://cdn.contentful.com/spaces/${FIXTURE_SPACE}/sync?sync_token=${token}&limit=${pageLimit}`
      });
    }
    const token = Buffer.from(JSON.stringify({ ...state, since: this.seq, offset: 0 })).toString(
      "base64url"
    );
    return json(200, {
      sys: { type: "Array" },
      items: page,
      nextSyncUrl: `https://cdn.contentful.com/spaces/${FIXTURE_SPACE}/sync?sync_token=${token}`
    });
  }
}

function withType<T extends { sys: object }>(item: T, type: "Entry" | "Asset"): T {
  return { ...item, sys: { ...item.sys, type } };
}

function collection(items: unknown[], extra: Record<string, unknown> = {}) {
  return { sys: { type: "Array" }, total: items.length, skip: 0, limit: 100, items, ...extra };
}

function linksOf(entry: Entry): Link[] {
  const found: Link[] = [];
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const record = value as { sys?: { type?: string } };
    if (record.sys?.type === "Link") {
      found.push(value as Link);
      return;
    }
    Object.values(value).forEach(visit);
  };
  for (const byLocale of Object.values(entry.fields)) visit(byLocale);
  return found;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/vnd.contentful.delivery.v1+json", ...headers }
  });
  return Promise.resolve({
    status: response.status,
    headers: response.headers,
    text: () => response.text()
  });
}
