import { redact } from "./config";
import type {
  Asset,
  CollectionResponse,
  ContentType,
  DeletedItem,
  Entry,
  Locale,
  SyncResponse
} from "./types";

/** The part of `fetch` the client needs. Tests pass a mock. */
export type ApiFetch = (
  url: string,
  init: { headers: Record<string, string>; method: "GET" }
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export class ContentfulApiError extends Error {
  readonly status: number;
  readonly requestId: string | undefined;
  constructor(status: number, message: string, requestId?: string) {
    super(message);
    this.name = "ContentfulApiError";
    this.status = status;
    this.requestId = requestId;
  }
}

/** The response was over Contentful's 7 MB limit. Ask for fewer items per page. */
export class ResponseTooBigError extends ContentfulApiError {
  constructor(requestId?: string) {
    super(400, "Contentful's response was too large for one page.", requestId);
    this.name = "ResponseTooBigError";
  }
}

export type ClientOptions = {
  base: string;
  spaceId: string;
  environment: string;
  accessToken: string;
  fetch?: ApiFetch;
  sleep?: (ms: number) => Promise<void>;
  /** Uncached requests per second. Contentful allows 55 on free plans and 78 on paid plans. Default 25. */
  requestsPerSecond?: number;
  /** Attempts for a rate limit or server error before giving up. Default 6. */
  maxAttempts?: number;
};

type Query = Record<string, string | number | boolean | undefined>;

const defaultFetch: ApiFetch = (url, init) => fetch(url, init);

function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type PageParams = {
  contentType?: string;
  order?: string;
  include?: number;
  select?: string;
  extra?: Query;
};

export type EntriesResult = {
  /** Entries the query matched. */
  entries: Entry[];
  /** Entries pulled in through `includes` that the query did not match. */
  linked: Entry[];
  assets: Asset[];
  /** Entries the API reported as unresolvable links in `errors`. */
  unresolved: Array<{ linkType: string; id: string }>;
};

/**
 * A small client for the Content Delivery (and Preview) API.
 *
 * - Sends the token in the `Authorization` header. It is never put in a URL,
 *   so request URLs are safe to log.
 * - Paces requests, honors `X-Contentful-RateLimit-Reset` on 429, and retries
 *   server errors with a backoff.
 * - Follows `pages.next` (cursor pagination) and `nextPageUrl` (Sync) by
 *   rebuilding the URL on the configured base, so the token is never sent to
 *   another host.
 */
export class CdaClient {
  readonly requests: string[] = [];
  private readonly http: ApiFetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly spacing: number;
  private readonly attempts: number;
  private nextSlot = 0;

  constructor(private readonly options: ClientOptions) {
    this.http = options.fetch ?? defaultFetch;
    this.sleep = options.sleep ?? realSleep;
    this.spacing = Math.ceil(1000 / Math.max(1, options.requestsPerSecond ?? 25));
    this.attempts = options.maxAttempts ?? 6;
  }

  private get root(): string {
    return `${this.options.base}/spaces/${encodeURIComponent(this.options.spaceId)}`;
  }

  private get envRoot(): string {
    return `${this.root}/environments/${encodeURIComponent(this.options.environment)}`;
  }

  private async pace(): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.spacing;
    if (slot > now) await this.sleep(slot - now);
  }

  private async getJson<T>(url: string): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.attempts; attempt += 1) {
      await this.pace();
      this.requests.push(url);
      let response: Awaited<ReturnType<ApiFetch>>;
      try {
        response = await this.http(url, {
          method: "GET",
          headers: {
            authorization: `Bearer ${this.options.accessToken}`,
            accept: "application/json"
          }
        });
      } catch (error) {
        lastError = error;
        await this.sleep(Math.min(8000, 500 * 2 ** (attempt - 1)));
        continue;
      }
      const text = await response.text();
      if (response.status === 429) {
        const reset = Number(response.headers.get("x-contentful-ratelimit-reset"));
        const seconds = Number.isFinite(reset) && reset > 0 ? reset : 1;
        lastError = new ContentfulApiError(429, "Contentful is rate limiting this token.");
        await this.sleep(seconds * 1000);
        continue;
      }
      if (response.status >= 500) {
        lastError = new ContentfulApiError(
          response.status,
          `Contentful answered ${response.status}.`
        );
        await this.sleep(Math.min(8000, 500 * 2 ** (attempt - 1)));
        continue;
      }
      if (response.status >= 400) throw this.apiError(response.status, text);
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new ContentfulApiError(response.status, "Contentful sent a reply that is not JSON.");
      }
    }
    const message =
      lastError instanceof Error ? lastError.message : "Contentful could not be reached.";
    throw new ContentfulApiError(
      lastError instanceof ContentfulApiError ? lastError.status : 0,
      redact(message, [this.options.accessToken])
    );
  }

  private apiError(status: number, text: string): ContentfulApiError {
    let message = "";
    let requestId: string | undefined;
    try {
      const body = JSON.parse(text) as { message?: string; requestId?: string };
      message = typeof body.message === "string" ? body.message : "";
      requestId = typeof body.requestId === "string" ? body.requestId : undefined;
    } catch {
      message = "";
    }
    if (/response size too big/i.test(message)) return new ResponseTooBigError(requestId);
    if (status === 401) {
      return new ContentfulApiError(
        status,
        "Contentful did not accept the access token. Check that it is a Content Delivery API token for this space.",
        requestId
      );
    }
    if (status === 403) {
      return new ContentfulApiError(
        status,
        "This token cannot read that environment. Check the token's environments in Contentful.",
        requestId
      );
    }
    if (status === 404) {
      return new ContentfulApiError(
        status,
        "Contentful did not find that space or environment. Check the space ID and environment.",
        requestId
      );
    }
    const clean = redact(message || `Contentful answered ${status}.`, [this.options.accessToken]);
    return new ContentfulApiError(status, clean, requestId);
  }

  private url(root: string, path: string, query: Query = {}): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      params.set(key, String(value));
    }
    const search = params.toString();
    return `${root}${path}${search ? `?${search}` : ""}`;
  }

  private rebase(next: string): string {
    const parsed = new URL(next, this.options.base);
    return `${this.options.base}${parsed.pathname}${parsed.search}`;
  }

  /** Confirms the space, environment, and token work. Returns the locales. */
  async locales(): Promise<Locale[]> {
    const body = await this.getJson<CollectionResponse<Locale>>(this.url(this.envRoot, "/locales"));
    return body.items;
  }

  /** Every content type. A space has at most 1,000 and one request carries up to 1,000. */
  async contentTypes(): Promise<ContentType[]> {
    const out: ContentType[] = [];
    let skip = 0;
    for (;;) {
      const body = await this.getJson<CollectionResponse<ContentType>>(
        this.url(this.envRoot, "/content_types", { limit: 1000, skip })
      );
      out.push(...body.items);
      skip += body.items.length;
      if (body.items.length === 0 || skip >= (body.total ?? skip)) break;
    }
    return out;
  }

  /** How many published entries a content type has. */
  async countEntries(contentType: string): Promise<number> {
    const body = await this.getJson<CollectionResponse<Entry>>(
      this.url(this.envRoot, "/entries", {
        content_type: contentType,
        limit: 1,
        select: "sys.id"
      })
    );
    return body.total ?? body.items.length;
  }

  /**
   * Entries of one content type, up to `max`, with linked entries and assets
   * in `includes`. All locales are returned. With onPage, deliver each page
   * to the consumer instead of accumulating results.
   */
  async entries(
    params: PageParams & { max: number | null; pageSize?: number; pagination: "cursor" | "skip" },
    onPage?: (page: EntriesResult) => Promise<void>
  ): Promise<EntriesResult> {
    const result: EntriesResult = { entries: [], linked: [], assets: [], unresolved: [] };
    const seenEntries = new Set<string>();
    const seenLinked = new Set<string>();
    const seenAssets = new Set<string>();
    let pageSize = Math.min(params.pageSize ?? 100, 1000);
    let skip = 0;
    let cursor: string | undefined;
    let useCursor = params.pagination === "cursor";
    for (;;) {
      const remaining = params.max === null ? pageSize : params.max - seenEntries.size;
      if (remaining <= 0) break;
      const limit = Math.max(1, Math.min(pageSize, remaining));
      const query: Query = {
        ...params.extra,
        content_type: params.contentType,
        order: params.order,
        include: params.include ?? 2,
        select: params.select,
        locale: "*",
        limit
      };
      if (useCursor) {
        if (cursor) query.pageNext = cursor;
        else query.cursor = true;
      } else {
        query.skip = skip;
      }
      let body: CollectionResponse<Entry>;
      try {
        body = await this.getJson<CollectionResponse<Entry>>(
          this.url(this.envRoot, "/entries", query)
        );
      } catch (error) {
        if (error instanceof ResponseTooBigError && limit > 1) {
          pageSize = Math.max(1, Math.floor(limit / 2));
          continue;
        }
        throw error;
      }
      if (useCursor && !cursor && body.pages === undefined && body.skip !== undefined) {
        useCursor = false;
        skip = 0;
        continue;
      }
      for (const entry of body.items) {
        if (seenEntries.has(entry.sys.id)) continue;
        seenEntries.add(entry.sys.id);
        result.entries.push(entry);
      }
      for (const entry of body.includes?.Entry ?? []) {
        if (seenLinked.has(entry.sys.id)) continue;
        seenLinked.add(entry.sys.id);
        result.linked.push(entry);
      }
      for (const asset of body.includes?.Asset ?? []) {
        if (seenAssets.has(asset.sys.id)) continue;
        seenAssets.add(asset.sys.id);
        result.assets.push(asset);
      }
      for (const error of body.errors ?? []) {
        const details = error.details;
        if (details?.id && details.linkType) {
          result.unresolved.push({ linkType: details.linkType, id: details.id });
        }
      }
      if (onPage) {
        await onPage({ ...result });
        result.entries = [];
        result.linked = [];
        result.assets = [];
        result.unresolved = [];
      }
      if (useCursor) {
        const next = body.pages?.next;
        if (!next) break;
        cursor = new URL(next, this.options.base).searchParams.get("pageNext") ?? undefined;
        if (!cursor) break;
      } else {
        skip += body.items.length;
        if (body.items.length === 0 || skip >= (body.total ?? 0)) break;
      }
    }
    result.linked = result.linked.filter((entry) => !seenEntries.has(entry.sys.id));
    return result;
  }

  /**
   * Entries by ID, one batch per request. IDs that are not published are not
   * returned. Used to resolve links the first request did not include.
   */
  async entriesByIds(ids: readonly string[], include = 1): Promise<EntriesResult> {
    return this.byIds("/entries", ids, include);
  }

  async assetsByIds(ids: readonly string[]): Promise<Asset[]> {
    const out = await this.byIds("/assets", ids, 0);
    return out.assets;
  }

  private async byIds(
    path: string,
    ids: readonly string[],
    include: number
  ): Promise<EntriesResult> {
    const result: EntriesResult = { entries: [], linked: [], assets: [], unresolved: [] };
    const unique = [...new Set(ids)];
    let size = 30;
    for (let start = 0; start < unique.length;) {
      const batch = unique.slice(start, start + size);
      let body: CollectionResponse<Entry & Asset>;
      try {
        body = await this.getJson<CollectionResponse<Entry & Asset>>(
          this.url(this.envRoot, path, {
            "sys.id[in]": batch.join(","),
            locale: "*",
            limit: batch.length,
            ...(path === "/entries" ? { include } : {})
          })
        );
      } catch (error) {
        if (error instanceof ResponseTooBigError && size > 1) {
          size = Math.max(1, Math.floor(size / 2));
          continue;
        }
        throw error;
      }
      start += batch.length;
      if (path === "/assets") result.assets.push(...(body.items as unknown as Asset[]));
      else result.entries.push(...(body.items as unknown as Entry[]));
      result.assets.push(...(body.includes?.Asset ?? []));
      result.linked.push(...(body.includes?.Entry ?? []));
    }
    return result;
  }

  /**
   * One Sync API stream. Pass `token` for a delta. Otherwise the first request
   * is an initial sync with `params`. Returns the next sync token to save. When
   * onPage is supplied, only the token is retained across pages.
   */
  async sync(
    input: {
      token?: string;
      params?: { type: "Entry" | "Asset" | "Deletion"; contentType?: string };
      pageSize?: number;
    },
    onPage?: (page: {
      entries: Entry[];
      assets: Asset[];
      deletedEntries: string[];
      deletedAssets: string[];
    }) => Promise<void>
  ): Promise<{
    entries: Entry[];
    assets: Asset[];
    deletedEntries: string[];
    deletedAssets: string[];
    nextSyncToken: string;
  }> {
    const out = {
      entries: [] as Entry[],
      assets: [] as Asset[],
      deletedEntries: [] as string[],
      deletedAssets: [] as string[],
      nextSyncToken: ""
    };
    let target: string = input.token
      ? this.url(this.envRoot, "/sync", { sync_token: input.token })
      : this.url(this.envRoot, "/sync", {
          initial: true,
          type: input.params?.type,
          content_type: input.params?.contentType,
          limit: input.pageSize ?? 500
        });
    for (;;) {
      const body = await this.getJson<SyncResponse>(target);
      for (const item of body.items) {
        const kind = syncKind(item);
        if (kind === "Entry") out.entries.push(item as Entry);
        else if (kind === "Asset") out.assets.push(item as Asset);
        else if (kind === "DeletedEntry") out.deletedEntries.push(syncId(item));
        else if (kind === "DeletedAsset") out.deletedAssets.push(syncId(item));
      }
      if (onPage) {
        await onPage({ ...out });
        out.entries = [];
        out.assets = [];
        out.deletedEntries = [];
        out.deletedAssets = [];
      }
      if (body.nextPageUrl) {
        target = this.rebase(body.nextPageUrl);
        continue;
      }
      if (!body.nextSyncUrl) {
        throw new ContentfulApiError(200, "Contentful ended a sync without a sync token.");
      }
      out.nextSyncToken =
        new URL(body.nextSyncUrl, this.options.base).searchParams.get("sync_token") ?? "";
      if (!out.nextSyncToken) {
        throw new ContentfulApiError(200, "Contentful ended a sync without a sync token.");
      }
      return out;
    }
  }
}

function syncKind(item: Entry | Asset | DeletedItem): string {
  const record = item as unknown as { sys?: { type?: string }; type?: string };
  return record.sys?.type ?? record.type ?? "";
}

function syncId(item: Entry | Asset | DeletedItem): string {
  const record = item as unknown as { sys?: { id?: string }; id?: string };
  return record.sys?.id ?? record.id ?? "";
}
