import { createHash } from "node:crypto";

import { publicFetch, type PublicRequest, type PublicResponse } from "@flagstage/core";
import {
  PENDING_ATTRIBUTE,
  canonicalEmbedUrl,
  PLUGINS_PATH,
  discoverOembedEndpoint,
  discoveredFrameHosts,
  embedFromOembed,
  embedSettingsFrom,
  isHtmlPath,
  oembedRequestUrl,
  pendingEmbeds,
  providerForUrl,
  providerInfo,
  upgradeEmbeds,
  type EmbedProvider,
  type EmbedSettings,
  type EmbedView,
  type ResolvedEmbed,
  type StoredThumbnail
} from "@flagstage/plugins";
import { embedCacheKey, type BlobStore, type OpenSource } from "@flagstage/storage";

/** Where thumbnails copied from an oEmbed answer are stored. The path is served with a one year immutable cache. */
export const EMBED_ASSET_DIR = "assets/embed";

/** An answer is reused this long. Past it, the next build asks again and keeps the old answer if the service is down. */
export const EMBED_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The most requests to services one build makes for embeds: each address it
 * asks about, and each thumbnail it downloads again for an answer it kept.
 * The rest keep a link, and a later build finishes them.
 */
export const MAX_EMBED_LOOKUPS = 200;

/** An address that did not answer is not picked up for a retry by itself until this long after. */
export const EMBED_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

const LOOKUP_CONCURRENCY = 4;
const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8000;
const USER_AGENT = "FlagstageEmbeds";

export type EmbedFetch = (url: string, request?: PublicRequest) => Promise<PublicResponse>;

type CacheEntry = {
  at: number;
  embed: ResolvedEmbed;
  thumbnail?: { sha256: string; ext: string };
  /** When the thumbnail last failed to download. It is not tried again by itself until {@link EMBED_RETRY_AFTER_MS} after. */
  thumbnailFailedAt?: number;
};

type CacheFile = {
  version: 1;
  entries: Record<string, CacheEntry>;
  /** Pages that still hold a link for an address, with those addresses. Only these are read again to finish the links. */
  pages?: Record<string, string[]>;
  /** When each address last went unanswered. */
  failed?: Record<string, number>;
};

/** Own properties only: an address or path such as `constructor` is not a key of the object. */
function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

export type EmbedStageStats = {
  pages: number;
  rewritten: number;
  /** Addresses answered by a service in this build. */
  resolved: number;
  /** Addresses answered from an earlier build's answer. */
  cached: number;
  /** Addresses that kept a plain link: no answer, an error, or past the lookup limit. */
  unresolved: number;
  /** Of those, addresses left for a later build because this one reached the limit. */
  deferred: number;
  /** The reason for each address that could not be resolved. */
  failures: Record<string, string>;
};

export type EmbedStageOptions = {
  settings: EmbedSettings;
  store: BlobStore;
  siteId: string;
  /** Asks a service. It must refuse addresses that are not public. */
  fetch: EmbedFetch;
  /** Fetches a thumbnail. It must refuse addresses that are not public. */
  fetchImage: EmbedFetch;
  /** sha256 of every file the site's blob pool already holds. */
  stored: ReadonlySet<string>;
  /** Store a file's bytes in the pool and return its sha256. */
  write(key: string, body: Uint8Array): Promise<string>;
  /** The oEmbed endpoint to ask for a known service. Defaults to the service's own. */
  endpointFor?(provider: EmbedProvider): string;
  now?(): number;
  maxLookups?: number;
  log?(line: string): void;
};

const decoder = new TextDecoder();

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

/** The kind of image the bytes are, from their first bytes, or null. A declared type is not trusted. */
function imageExtension(body: Uint8Array): string | null {
  const at = (index: number) => body[index] ?? 0;
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpg";
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "png";
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return "gif";
  const text = (from: number, to: number) => String.fromCharCode(...body.slice(from, to));
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp";
  if (text(4, 12) === "ftypavif") return "avif";
  return null;
}

function validEntry(value: unknown): value is CacheEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<CacheEntry>;
  const embed = entry.embed as Partial<ResolvedEmbed> | undefined;
  if (typeof entry.at !== "number" || !embed || embed.v !== 1) return false;
  if (typeof embed.url !== "string" || typeof embed.title !== "string") return false;
  if (typeof embed.provider?.name !== "string") return false;
  if (embed.player && typeof embed.player.src !== "string") return false;
  if (entry.thumbnailFailedAt !== undefined && typeof entry.thumbnailFailedAt !== "number") {
    return false;
  }
  const thumb = entry.thumbnail;
  return (
    thumb === undefined ||
    (typeof thumb.sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(thumb.sha256) &&
      /^[a-z0-9]{3,4}$/.test(thumb.ext))
  );
}

/**
 * The embed step of a publish: it asks each embed's service about the
 * address once, keeps the answer, copies the thumbnail into the site, and
 * writes the facade the page shows.
 *
 * Feed it each built HTML page. A page with no embed costs one string search.
 * An address is asked about once however many pages use it, and not again
 * until its answer is a month old. At most {@link MAX_EMBED_LOOKUPS} requests
 * to services are made per build, four at a time, so a publish takes bounded
 * time and a service that is down costs a timeout per address and not the
 * publish. Pages are not kept, so memory follows the number of distinct
 * addresses.
 * It is safe to call {@link EmbedStage.page} concurrently.
 *
 * An address that is not answered, or is left for a later build by the limit,
 * keeps a link in its page. An incremental build does not rebuild a page
 * nothing changed, so the stage remembers which pages still hold a link and
 * {@link EmbedStage.retryPages} names the ones worth reading again.
 *
 * Every request goes through the public-address guard the importer uses, and
 * a build is the only place a request is made: a published page never asks a
 * service anything.
 */
export class EmbedStage {
  private cache: Promise<CacheFile> | null = null;
  private readonly views = new Map<string, Promise<EmbedView | null>>();
  private readonly used = new Map<string, string>();
  private readonly written = new Set<string>();
  private readonly failed = new Map<string, string>();
  private readonly cleared = new Set<string>();
  private readonly leftover = new Map<string, string[]>();
  private readonly counters = { pages: 0, rewritten: 0, resolved: 0, cached: 0, deferred: 0 };
  private started = 0;
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private dirty = false;

  constructor(private readonly options: EmbedStageOptions) {}

  /** Output keys of the thumbnails the pages seen so far use, with their hash. */
  variants(): Record<string, string> {
    return Object.fromEntries([...this.used.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  stats(): EmbedStageStats {
    return {
      ...this.counters,
      unresolved: this.failed.size,
      failures: Object.fromEntries([...this.failed.entries()].sort(([a], [b]) => (a < b ? -1 : 1)))
    };
  }

  async page(path: string, html: string): Promise<string> {
    if (!isHtmlPath(path)) return html;
    const requests = html.includes(PENDING_ATTRIBUTE) ? pendingEmbeds(html) : [];
    if (requests.length === 0) {
      this.cleared.add(path);
      return html;
    }
    this.counters.pages += 1;
    const views = new Map<string, EmbedView | null>();
    await Promise.all(
      [...new Set(requests.map((request) => request.url))].map(async (url) => {
        views.set(url, await this.view(url));
      })
    );
    const out = upgradeEmbeds(html, (url) => views.get(url), {
      privacy: this.options.settings.privacy
    });
    if (out !== html) this.counters.rewritten += 1;
    const left = [
      ...new Set(
        pendingEmbeds(out)
          .map((request) => request.url)
          .filter((url) => canonicalEmbedUrl(url) !== null)
      )
    ].sort();
    if (left.length > 0) this.leftover.set(path, left);
    else this.cleared.add(path);
    return out;
  }

  /**
   * Pages an earlier build left with a link for an address that is worth
   * asking about again now: one this build can answer from what it kept, one a
   * limit left unasked, or one that did not answer more than
   * {@link EMBED_RETRY_AFTER_MS} ago. Feed each, as it was published, to
   * {@link EmbedStage.page}. `exists` says whether the site still has a page.
   * The pages named hold at most as many addresses to ask about as the limit
   * allows, so a build reads a bounded number of pages.
   */
  async retryPages(exists: (path: string) => boolean): Promise<string[]> {
    const file = await this.loadCache();
    const pages = file.pages ?? {};
    const now = this.now();
    const budget = this.options.maxLookups ?? MAX_EMBED_LOOKUPS;
    const chosen = new Set<string>();
    const retry: string[] = [];
    for (const path of Object.keys(pages).sort()) {
      if (!exists(path)) {
        delete pages[path];
        this.dirty = true;
        continue;
      }
      let take = false;
      for (const url of own(pages, path) ?? []) {
        const known = own(file.entries, url);
        if (known && now - known.at < EMBED_CACHE_TTL_MS) take = true;
        else if (chosen.has(url)) take = true;
        else if (chosen.size < budget) {
          const failedAt = own(file.failed, url);
          if (failedAt !== undefined && now - failedAt < EMBED_RETRY_AFTER_MS) continue;
          chosen.add(url);
          take = true;
        }
      }
      if (take) retry.push(path);
    }
    return retry;
  }

  /** Keep what this build learned for the next one. A failure to save never fails the publish. */
  async finish(): Promise<void> {
    if (!this.cache && this.cleared.size === 0 && this.leftover.size === 0) return;
    const file = await this.loadCache();
    const pages = (file.pages ??= {});
    for (const path of this.cleared) {
      if (Object.hasOwn(pages, path)) {
        delete pages[path];
        this.dirty = true;
      }
    }
    for (const [path, urls] of this.leftover) {
      if (own(pages, path)?.join("\n") !== urls.join("\n")) {
        pages[path] = urls;
        this.dirty = true;
      }
    }
    if (!this.dirty) return;
    const now = this.now();
    for (const [url, entry] of Object.entries(file.entries)) {
      if (now - entry.at > EMBED_CACHE_TTL_MS * 2) delete file.entries[url];
    }
    for (const [url, at] of Object.entries(file.failed ?? {})) {
      if (now - at > EMBED_CACHE_TTL_MS) delete file.failed?.[url];
    }
    try {
      await this.options.store.put(
        embedCacheKey(this.options.siteId),
        new TextEncoder().encode(JSON.stringify(file)),
        "application/json"
      );
      this.dirty = false;
    } catch (error) {
      this.log(`could not save the oEmbed answers: ${messageOf(error)}`);
    }
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  private log(line: string): void {
    this.options.log?.(line);
  }

  private view(url: string): Promise<EmbedView | null> {
    let pending = this.views.get(url);
    if (!pending) {
      pending = this.load(url);
      this.views.set(url, pending);
    }
    return pending;
  }

  /** Take one of this build's requests to services. False when they are used up. */
  private reserve(): boolean {
    if (this.started >= (this.options.maxLookups ?? MAX_EMBED_LOOKUPS)) return false;
    this.started += 1;
    return true;
  }

  private defer(url: string): void {
    this.counters.deferred += 1;
    this.failed.set(url, "Not asked about in this build. The limit on lookups was reached.");
  }

  private async load(url: string): Promise<EmbedView | null> {
    if (canonicalEmbedUrl(url) === null) {
      this.failed.set(url, "The address of this embed is not a web address.");
      return null;
    }
    const cache = await this.loadCache();
    const known = own(cache.entries, url);
    if (known && this.now() - known.at < EMBED_CACHE_TTL_MS) {
      this.counters.cached += 1;
      const view = await this.viewOf(known);
      if (!view) this.defer(url);
      return view;
    }
    if (!this.reserve()) {
      this.defer(url);
      return known ? this.viewOf(known) : null;
    }
    try {
      const embed = await this.slot(() => this.resolve(url));
      if (!embed) {
        this.noAnswer(cache, url, "The service did not answer with oEmbed data.");
        return known ? this.viewOf(known) : null;
      }
      const entry: CacheEntry = { at: this.now(), embed };
      await this.slot(() => this.fetchThumbnail(entry));
      cache.entries[url] = entry;
      if (cache.failed && Object.hasOwn(cache.failed, url)) delete cache.failed[url];
      this.dirty = true;
      this.counters.resolved += 1;
      return this.viewOf(entry);
    } catch (error) {
      const reason = messageOf(error);
      this.noAnswer(cache, url, reason);
      this.log(`${url}: ${reason}`);
      return known ? this.viewOf(known) : null;
    }
  }

  private noAnswer(cache: CacheFile, url: string, reason: string): void {
    this.failed.set(url, reason);
    (cache.failed ??= {})[url] = this.now();
    this.dirty = true;
  }

  /**
   * The facade for an answer. A thumbnail the pool does not hold is downloaded
   * again, which uses one of the build's requests, and one that failed is not
   * tried again until {@link EMBED_RETRY_AFTER_MS} later. Null when the limit
   * leaves no request for it, so the page keeps its link and a later build
   * finishes it.
   */
  private async viewOf(entry: CacheEntry): Promise<EmbedView | null> {
    let thumbnail = entry.thumbnail;
    if (thumbnail && !this.holds(thumbnail.sha256)) thumbnail = undefined;
    if (!thumbnail && entry.embed.thumbnailUrl && !this.recentlyFailed(entry)) {
      if (!this.reserve()) return null;
      await this.slot(() => this.fetchThumbnail(entry));
      thumbnail = entry.thumbnail;
    }
    if (!thumbnail) return { embed: entry.embed };
    const key = `${EMBED_ASSET_DIR}/${thumbnail.sha256.slice(0, 16)}.${thumbnail.ext}`;
    this.used.set(key, thumbnail.sha256);
    const stored: StoredThumbnail = {
      path: `/${key}`,
      ...(entry.embed.thumbnailWidth && entry.embed.thumbnailHeight
        ? { width: entry.embed.thumbnailWidth, height: entry.embed.thumbnailHeight }
        : {})
    };
    return { embed: entry.embed, thumbnail: stored };
  }

  private holds(sha256: string): boolean {
    return this.options.stored.has(sha256) || this.written.has(sha256);
  }

  private recentlyFailed(entry: CacheEntry): boolean {
    return (
      entry.thumbnailFailedAt !== undefined &&
      this.now() - entry.thumbnailFailedAt < EMBED_RETRY_AFTER_MS
    );
  }

  private async fetchThumbnail(entry: CacheEntry): Promise<void> {
    try {
      const thumbnail = await this.copyThumbnail(entry.embed);
      if (!thumbnail) return;
      entry.thumbnail = thumbnail;
      delete entry.thumbnailFailedAt;
    } catch (error) {
      entry.thumbnailFailedAt = this.now();
      this.log(`${entry.embed.url} thumbnail: ${messageOf(error)}`);
    }
    this.dirty = true;
  }

  private async loadCache(): Promise<CacheFile> {
    this.cache ??= (async () => {
      const empty: CacheFile = { version: 1, entries: {}, pages: {}, failed: {} };
      const object = await this.options.store.get(embedCacheKey(this.options.siteId));
      if (!object) return empty;
      try {
        const parsed = JSON.parse(decoder.decode(object.body)) as Partial<CacheFile>;
        if (parsed.version !== 1 || typeof parsed.entries !== "object" || !parsed.entries) {
          return empty;
        }
        for (const [url, entry] of Object.entries(parsed.entries)) {
          if (canonicalEmbedUrl(url) !== null && validEntry(entry)) empty.entries[url] = entry;
        }
        for (const [path, urls] of Object.entries(parsed.pages ?? {})) {
          if (isHtmlPath(path) && Array.isArray(urls) && urls.every((u) => typeof u === "string")) {
            (empty.pages ??= {})[path] = urls;
          }
        }
        for (const [url, at] of Object.entries(parsed.failed ?? {})) {
          if (canonicalEmbedUrl(url) !== null && typeof at === "number") {
            (empty.failed ??= {})[url] = at;
          }
        }
      } catch {
        return { version: 1, entries: {}, pages: {}, failed: {} };
      }
      return empty;
    })();
    return this.cache;
  }

  private async slot<T>(run: () => Promise<T>): Promise<T> {
    while (this.active >= LOOKUP_CONCURRENCY) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await run();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }

  private async resolve(url: string): Promise<ResolvedEmbed | null> {
    const provider = providerForUrl(url);
    if (provider) {
      const endpoint = this.options.endpointFor?.(provider) ?? provider.endpoint;
      return embedFromOembed({
        pageUrl: url,
        json: await this.answer(oembedRequestUrl(endpoint, url)),
        provider: { id: provider.id, name: provider.label },
        frameHosts: provider.frameHosts
      });
    }
    // Only the start of the page is read to find its oEmbed link, so a page over the limit is cut and not refused.
    const page = await this.options.fetch(url, { truncate: true });
    if (page.status !== 200) throw new Error(`The page answered ${page.status}.`);
    const endpoint = discoverOembedEndpoint(decoder.decode(page.body), page.url);
    if (!endpoint) throw new Error("The page does not advertise an oEmbed endpoint.");
    return embedFromOembed({
      pageUrl: url,
      json: await this.answer(endpoint),
      provider: providerInfo(url),
      frameHosts: discoveredFrameHosts(url, endpoint)
    });
  }

  private async answer(address: string): Promise<unknown> {
    const response = await this.options.fetch(address);
    if (response.status !== 200)
      throw new Error(`The oEmbed endpoint answered ${response.status}.`);
    try {
      return JSON.parse(decoder.decode(response.body));
    } catch {
      throw new Error("The oEmbed endpoint did not answer with JSON.");
    }
  }

  private async copyThumbnail(embed: ResolvedEmbed): Promise<CacheEntry["thumbnail"] | null> {
    if (!embed.thumbnailUrl) return null;
    const response = await this.options.fetchImage(embed.thumbnailUrl);
    if (response.status !== 200) throw new Error(`The thumbnail answered ${response.status}.`);
    const ext = imageExtension(response.body);
    if (!ext) throw new Error("The thumbnail is not a JPEG, PNG, GIF, WebP, or AVIF image.");
    const hash = sha256(response.body);
    const key = `${EMBED_ASSET_DIR}/${hash.slice(0, 16)}.${ext}`;
    await this.options.write(key, response.body);
    this.written.add(hash);
    return { sha256: hash, ext };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The request failed.";
}

/**
 * The oEmbed endpoint for a known service when `FLAGSTAGE_OEMBED_API_BASE` is
 * set: `{base}/oembed/{service id}`. It exists so tests can stand in for the
 * services. It is read from the process environment only, never from a site.
 */
export function endpointFromEnv(
  env: Record<string, string | undefined>
): ((provider: EmbedProvider) => string) | undefined {
  const base = env.FLAGSTAGE_OEMBED_API_BASE?.trim().replace(/\/+$/, "");
  if (!base) return undefined;
  return (provider) => `${base}/oembed/${provider.id}`;
}

export async function openEmbedStage(input: {
  open: OpenSource;
  store: BlobStore;
  siteId: string;
  stored: ReadonlySet<string>;
  write(key: string, body: Uint8Array): Promise<string>;
  env?: Record<string, string | undefined>;
  fetch?: EmbedFetch;
  fetchImage?: EmbedFetch;
  now?(): number;
  maxLookups?: number;
  log?(line: string): void;
}): Promise<EmbedStage | null> {
  if (!input.open.refs.has(PLUGINS_PATH)) return null;
  const config = await input.open.get(PLUGINS_PATH);
  const settings = embedSettingsFrom(config ? decoder.decode(config.body) : null);
  if (!settings) return null;
  const env = input.env ?? process.env;
  const guarded = (accept: string, maxBytes: number): EmbedFetch =>
    publicFetch({ env, accept, maxBytes, timeoutMs: REQUEST_TIMEOUT_MS, userAgent: USER_AGENT });
  const endpointFor = endpointFromEnv(env);
  return new EmbedStage({
    settings,
    store: input.store,
    siteId: input.siteId,
    fetch: input.fetch ?? guarded("application/json, text/html;q=0.9, */*;q=0.1", MAX_ANSWER_BYTES),
    fetchImage: input.fetchImage ?? guarded("image/*", MAX_THUMBNAIL_BYTES),
    stored: input.stored,
    write: input.write,
    ...(endpointFor ? { endpointFor } : {}),
    ...(input.now ? { now: input.now } : {}),
    ...(input.maxLookups ? { maxLookups: input.maxLookups } : {}),
    ...(input.log ? { log: input.log } : {})
  });
}
