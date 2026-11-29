import { createHash } from "node:crypto";

import { publicFetch, type PublicResponse } from "@flagstage/core";
import {
  PENDING_ATTRIBUTE,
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

/** The most addresses one build asks a service about. The rest keep a link and are asked about next time. */
export const MAX_EMBED_LOOKUPS = 200;

const LOOKUP_CONCURRENCY = 4;
const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8000;
const USER_AGENT = "FlagstageEmbeds";

export type EmbedFetch = (url: string) => Promise<PublicResponse>;

type CacheEntry = {
  at: number;
  embed: ResolvedEmbed;
  thumbnail?: { sha256: string; ext: string };
};

type CacheFile = { version: 1; entries: Record<string, CacheEntry> };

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
 * until its answer is a month old. At most {@link MAX_EMBED_LOOKUPS} addresses
 * are asked about per build, four at a time, so a publish takes bounded time
 * and a service that is down costs a timeout per address and not the publish.
 * Pages are not kept, so memory follows the number of distinct addresses.
 * It is safe to call {@link EmbedStage.page} concurrently.
 *
 * Every request goes through the public-address guard the importer uses, and
 * a build is the only place a request is made: a published page never asks a
 * service anything.
 */
export class EmbedStage {
  private cache: Promise<CacheFile> | null = null;
  private readonly views = new Map<string, Promise<EmbedView | null>>();
  private readonly used = new Map<string, string>();
  private readonly failed = new Map<string, string>();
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
    if (!isHtmlPath(path) || !html.includes(PENDING_ATTRIBUTE)) return html;
    const requests = pendingEmbeds(html);
    if (requests.length === 0) return html;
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
    return out;
  }

  /** Keep the answers this build learned for the next one. A failure to save never fails the publish. */
  async finish(): Promise<void> {
    if (!this.dirty || !this.cache) return;
    const file = await this.cache;
    const now = this.now();
    for (const [url, entry] of Object.entries(file.entries)) {
      if (now - entry.at > EMBED_CACHE_TTL_MS * 2) delete file.entries[url];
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

  private async load(url: string): Promise<EmbedView | null> {
    const cache = await this.loadCache();
    const known = cache.entries[url];
    if (known && this.now() - known.at < EMBED_CACHE_TTL_MS) {
      this.counters.cached += 1;
      return this.viewOf(known);
    }
    if (this.started >= (this.options.maxLookups ?? MAX_EMBED_LOOKUPS)) {
      this.counters.deferred += 1;
      this.failed.set(url, "Not asked about in this build. The limit on lookups was reached.");
      return known ? this.viewOf(known) : null;
    }
    this.started += 1;
    try {
      const embed = await this.slot(() => this.resolve(url));
      if (!embed) {
        this.failed.set(url, "The service did not answer with oEmbed data.");
        return known ? this.viewOf(known) : null;
      }
      const entry: CacheEntry = { at: this.now(), embed };
      try {
        const thumbnail = await this.slot(() => this.copyThumbnail(embed));
        if (thumbnail) entry.thumbnail = thumbnail;
      } catch (error) {
        this.log(`${url} thumbnail: ${messageOf(error)}`);
      }
      cache.entries[url] = entry;
      this.dirty = true;
      this.counters.resolved += 1;
      return this.viewOf(entry);
    } catch (error) {
      const reason = messageOf(error);
      this.failed.set(url, reason);
      this.log(`${url}: ${reason}`);
      return known ? this.viewOf(known) : null;
    }
  }

  private async viewOf(entry: CacheEntry): Promise<EmbedView> {
    let thumbnail = entry.thumbnail;
    if (thumbnail && !this.options.stored.has(thumbnail.sha256)) thumbnail = undefined;
    if (!thumbnail && entry.embed.thumbnailUrl) {
      try {
        thumbnail = (await this.slot(() => this.copyThumbnail(entry.embed))) ?? undefined;
        if (thumbnail) {
          entry.thumbnail = thumbnail;
          this.dirty = true;
        }
      } catch (error) {
        this.log(`${entry.embed.url} thumbnail: ${messageOf(error)}`);
      }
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

  private async loadCache(): Promise<CacheFile> {
    this.cache ??= (async () => {
      const empty: CacheFile = { version: 1, entries: {} };
      const object = await this.options.store.get(embedCacheKey(this.options.siteId));
      if (!object) return empty;
      try {
        const parsed = JSON.parse(decoder.decode(object.body)) as Partial<CacheFile>;
        if (parsed.version !== 1 || typeof parsed.entries !== "object" || !parsed.entries) {
          return empty;
        }
        for (const [url, entry] of Object.entries(parsed.entries)) {
          if (validEntry(entry)) empty.entries[url] = entry;
        }
      } catch {
        return empty;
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
    const page = await this.options.fetch(url);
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
