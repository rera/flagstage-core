import { describeTransfer } from "./capture";
import { createHash } from "node:crypto";

import { ASSET_MAP_PATH, emptyAssetMap, parseAssetMap, type AssetMap } from "@flagstage/plugins";
import { streamOf, contentTypeForKey } from "@flagstage/storage";

import { isActiveContent } from "./asset-download";
import { imageSize } from "./image-size";
import type { PreviousSource } from "./interface";
import { mediaRefsIn, type MediaKind } from "./media-refs";
import { MAX_PUBLIC_FETCH_BYTES, PublicFetchTooLarge } from "./public-fetch";
import type { CapturedFile, Fetched, PageFetch } from "./types";

export const HOSTED_ROOT = "assets/hosted";

/** The most one image or font may weigh. */
export const MAX_HOSTED_FILE_BYTES = MAX_PUBLIC_FETCH_BYTES;
/** The most one video or audio file may weigh. */
export const MAX_HOSTED_MEDIA_BYTES = 64 * 1024 * 1024;
/** The most an import downloads from other hosts, all files together. */
export const MAX_HOSTED_TOTAL_BYTES = 256 * 1024 * 1024;
/** An image this small on both sides is a tracking pixel or a spacer, not a picture. */
const TRACKING_PIXEL_SIDE = 2;
const DOWNLOAD_CONCURRENCY = 6;
const FRAGMENT = /#.*$/;
/**
 * Content types a server gives to a file it does not name a type for. A font
 * is often served this way. The file still loads from its host, so it is not
 * reported as a missing asset.
 */
const UNTYPED = new Set(["application/octet-stream", "binary/octet-stream"]);

export type MediaClass = "image" | "font" | "av";

/**
 * File extensions by content type. The first is the one a file gets when its
 * address does not end in one of them.
 */
const EXTENSIONS: ReadonlyArray<readonly [string, ...string[]]> = [
  ["image/jpeg", "jpg", "jpeg", "jpe", "jfif"],
  ["image/pjpeg", "jpg", "jpeg", "jpe", "jfif"],
  ["image/png", "png"],
  ["image/apng", "png", "apng"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/bmp", "bmp"],
  ["image/x-ms-bmp", "bmp"],
  ["image/x-icon", "ico"],
  ["image/vnd.microsoft.icon", "ico"],
  ["image/tiff", "tif", "tiff"],
  ["image/heic", "heic"],
  ["image/heif", "heif"],
  ["image/jxl", "jxl"],
  ["font/woff", "woff"],
  ["font/woff2", "woff2"],
  ["font/ttf", "ttf"],
  ["font/otf", "otf"],
  ["font/sfnt", "ttf", "otf"],
  ["application/font-woff", "woff"],
  ["application/x-font-woff", "woff"],
  ["application/font-woff2", "woff2"],
  ["application/x-font-ttf", "ttf"],
  ["application/x-font-truetype", "ttf"],
  ["application/x-font-opentype", "otf"],
  ["application/x-font-otf", "otf"],
  ["application/vnd.ms-fontobject", "eot"],
  ["video/mp4", "mp4", "m4v"],
  ["video/webm", "webm"],
  ["video/ogg", "ogv", "ogg"],
  ["video/quicktime", "mov"],
  ["video/mpeg", "mpg", "mpeg"],
  ["video/x-matroska", "mkv"],
  ["video/x-msvideo", "avi"],
  ["video/3gpp", "3gp"],
  ["audio/mpeg", "mp3", "mpga"],
  ["audio/mp3", "mp3"],
  ["audio/mp4", "m4a", "mp4"],
  ["audio/x-m4a", "m4a"],
  ["audio/aac", "aac"],
  ["audio/ogg", "ogg", "oga", "opus"],
  ["audio/opus", "opus"],
  ["audio/wav", "wav"],
  ["audio/x-wav", "wav"],
  ["audio/wave", "wav"],
  ["audio/webm", "weba", "webm"],
  ["audio/flac", "flac"]
];

const BY_TYPE = new Map(EXTENSIONS.map(([type, ...names]) => [type, names]));

function essence(contentType: string): string {
  return contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/**
 * What kind of media a response is, from its Content-Type alone. A name or an
 * address says nothing about what the server sent. SVG is not media here: it
 * can carry script, and it is not stored on the site's origin.
 */
export function mediaClass(contentType: string): MediaClass | null {
  const type = essence(contentType);
  if (isActiveContent(type)) return null;
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/") || type.startsWith("audio/")) return "av";
  if (type.startsWith("font/") || (BY_TYPE.has(type) && type.includes("font"))) return "font";
  return null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Hostnames from settings, lowercase, with any scheme, port, or path removed. */
export function normalizeHosts(values: readonly string[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    const host = value
      .trim()
      .toLowerCase()
      .replace(/^(?:https?:)?\/\//, "")
      .replace(/[/?#].*$/, "");
    if (/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/.test(host)) out.add(host);
  }
  return [...out].sort();
}

/** Matches an address on one of `hosts` in any text, with or without a scheme. */
export function urlPattern(hosts: readonly string[]): RegExp {
  const names = hosts.map(escapeRegex).join("|");
  return new RegExp(`(?:https?:)?//(?:${names})(?![\\w.-])(?:/[^\\s"'<>()\\\\]*)?`, "gi");
}

/** Cuts a match back to the URL: no trailing punctuation, and no HTML-escaped quote after it. */
export function trimMatch(raw: string): string {
  const cut = raw.search(/&(?:quot|apos|lt|gt|#0*39);/i);
  return (cut < 0 ? raw : raw.slice(0, cut)).replace(/[.,;:!?]+$/, "");
}

function safeName(url: string): string {
  let last = "";
  try {
    last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
  } catch {
    last = "";
  }
  const cleaned = last
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "");
  return cleaned || "file";
}

/** Whether the site would serve a file with this name as HTML, SVG, XML, or script. Published files get their type from the extension. */
function servedAsActive(name: string): boolean {
  return isActiveContent(contentTypeForKey(name));
}

/** An extension for a media type this file does not list, so the address's own extension never decides how the file is served. */
function subtypeExtension(type: string): string {
  const subtype = (type.split("/")[1] ?? "")
    .split("+")[0]
    ?.replace(/^(?:x-|vnd\.)/, "")
    .replace(/[^a-z0-9]/g, "");
  return subtype && subtype.length <= 8 && !servedAsActive(`file.${subtype}`) ? subtype : "bin";
}

const NAME_LIMIT = 80;

/**
 * A stable path for an address: the same URL is stored at the same path on
 * every import. Pass the response's content type and the file name ends in an
 * extension that matches it, which an address such as a signed image link
 * does not have.
 */
export function hostedPath(url: string, contentType = ""): string {
  const id = createHash("sha256").update(url).digest("hex");
  let name = safeName(url);
  const type = essence(contentType);
  const names = BY_TYPE.get(type) ?? (mediaClass(type) ? [subtypeExtension(type)] : undefined);
  const own = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  const first = names?.[0];
  if (first && !(own && names.includes(own))) {
    const stem = own ? name.slice(0, name.length - own.length - 1) : name;
    name = `${stem.slice(0, NAME_LIMIT)}.${first}`;
  } else if (name.length > NAME_LIMIT) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : "";
    name = `${name.slice(0, NAME_LIMIT - extension.length)}${extension}`;
  }
  if (servedAsActive(name)) name = `${name}.bin`;
  return `${HOSTED_ROOT}/${id}/${name}`;
}

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

/** Takes a page or stylesheet the crawler just captured, so its media downloads while the addresses are fresh. */
export type MediaScanner = {
  scan(text: string, kind: MediaKind): void;
};

export type MediaResult =
  | { ok: true; file: CapturedFile; reused: boolean }
  | {
      ok: false;
      reason: string;
      /** Whether the address belongs in the import report's missing assets. */
      report: boolean;
    };

export type MediaOptions = {
  destination?: { store: import("@flagstage/storage").BlobStore; prefix: string };
  /** The imported site's address. Its own files are crawled, so only an address with no extension is looked at here. */
  sourceUrl?: string;
  /** Hosts an import copies every file from, as the site's settings name them. */
  hosts?: readonly string[];
  /** Hosts an import never copies from. Wins over `hosts`. */
  skipHosts?: readonly string[];
  fetchPage: PageFetch;
  /** The import's asset cap, counting files the importer already stored. */
  maxAssets: number;
  /** The previous snapshot's files. A file already in it is not downloaded again. */
  previous?: PreviousSource;
  maxFileBytes?: number;
  maxMediaBytes?: number;
  maxTotalBytes?: number;
  concurrency?: number;
};

export type MediaAddress = { key: string; fragment: string };

function gate(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async (task) => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else active += 1;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

/**
 * The downloads of one import: media from any host, fetched once each and
 * kept until the asset step rewrites the pages.
 *
 * The crawler hands it each page as it captures it (`scan`), so an address
 * that is only good for a short time is fetched within seconds of the page
 * that carries it. The asset step asks for the same addresses again
 * (`request`) and gets the answer already waiting. An address nobody scanned
 * is fetched then.
 *
 * Only responses whose Content-Type says image, font, video, or audio are
 * kept, except from a host the site names in `hosts`, which keeps what it
 * always has: any file that is not active content.
 */
export class MediaDownloads implements MediaScanner {
  readonly hosts: ReadonlySet<string>;
  readonly skipHosts: ReadonlySet<string>;
  private readonly origin: string | null;
  private readonly answers = new Map<string, Promise<MediaResult>>();
  private readonly stop = new AbortController();
  private readonly limit: <T>(task: () => Promise<T>) => Promise<T>;
  private prior: Promise<AssetMap> | undefined;
  private started = 0;
  private bytes = 0;
  /** Set once a file did not fit in the total, so later files are not downloaded only to be dropped. */
  private full = false;

  constructor(private readonly options: MediaOptions) {
    this.hosts = new Set(normalizeHosts(options.hosts ?? []));
    this.skipHosts = new Set(normalizeHosts(options.skipHosts ?? []));
    this.origin = originOf(options.sourceUrl);
    this.limit = gate(Math.max(1, options.concurrency ?? DOWNLOAD_CONCURRENCY));
  }

  /** `.flagstage/assets.json` from the previous snapshot, or an empty map. */
  priorMap(): Promise<AssetMap> {
    this.prior ??= (async () => {
      const text = await this.options.previous?.(ASSET_MAP_PATH);
      return text ? parseAssetMap(new TextDecoder().decode(text)) : emptyAssetMap();
    })();
    return this.prior;
  }

  /**
   * The address a reference stands for, or null when it is not one to copy:
   * not http or https, a skipped host, the site's home, or a file on the
   * imported site's own host, which the crawl stores itself. A path on that
   * host with no extension is kept, to be classed by its response.
   */
  address(raw: string): MediaAddress | null {
    const value = raw.trim();
    let absolute: string;
    if (value.startsWith("//")) absolute = `https:${value}`;
    else if (/^https?:\/\//i.test(value)) absolute = value;
    else if (value.startsWith("/") && this.origin) absolute = `${this.origin}${value}`;
    else return null;
    let url: URL;
    try {
      url = new URL(absolute);
    } catch {
      return null;
    }
    if (this.skipHosts.has(url.host) || this.skipHosts.has(url.hostname)) return null;
    if (this.isOwn(url) && lastSegment(url).includes(".")) return null;
    if (url.pathname === "/" && !url.search) return null;
    const fragment = FRAGMENT.exec(url.hash)?.[0] ?? "";
    url.hash = "";
    return { key: url.href, fragment };
  }

  /** Whether a site setting names this address's host. */
  isNamed(key: string): boolean {
    try {
      return this.hosts.has(new URL(key).host);
    } catch {
      return false;
    }
  }

  /** Starts downloading what a page or stylesheet loads. Nothing waits on it. */
  scan(text: string, kind: MediaKind): void {
    for (const raw of mediaRefsIn(text, kind)) {
      const found = this.address(raw);
      if (found) void this.request(found.key);
    }
  }

  /** The file at an address, downloaded once however many times it is asked for. */
  request(key: string): Promise<MediaResult> {
    let answer = this.answers.get(key);
    if (!answer) {
      answer = this.fetch(key).catch((error: unknown) =>
        fail(
          error instanceof PublicFetchTooLarge
            ? `The file is larger than the ${megabytes(error.limit)} limit.`
            : "The file did not download."
        )
      );
      this.answers.set(key, answer);
    }
    return answer;
  }

  /**
   * Ends the import's downloads: the ones in flight are aborted, the ones
   * waiting for a turn never start, and every kept answer, which holds a
   * file's bytes, is dropped. Call it once the asset step has returned or the
   * import has failed, so nothing the pages no longer need keeps downloading.
   */
  async close(): Promise<void> {
    this.stop.abort();
    const pending = [...this.answers.values()];
    this.answers.clear();
    await Promise.allSettled(pending);
  }

  private download(
    key: string,
    stream: import("./types").FetchRequest["stream"]
  ): Promise<Fetched | null> {
    if (this.stop.signal.aborted) return Promise.resolve(null);
    return this.options.fetchPage(key, {
      signal: this.stop.signal,
      stream,
      maxBytes: (contentType) => this.capFor(contentType)
    });
  }

  private capFor(contentType: string): number {
    return mediaClass(contentType) === "av"
      ? (this.options.maxMediaBytes ?? MAX_HOSTED_MEDIA_BYTES)
      : (this.options.maxFileBytes ?? MAX_HOSTED_FILE_BYTES);
  }

  private isOwn(url: URL): boolean {
    return this.origin !== null && url.origin === this.origin;
  }

  private async reuse(key: string): Promise<MediaResult | null> {
    const previous = this.options.previous;
    if (!previous) return null;
    const prior = await this.priorMap();
    const path = prior.urls[key];
    const known = path ? prior.files[path] : undefined;

    if (path && known && previous.ref) {
      const ref = await previous.ref(path.slice(1));
      if (ref?.hash === known.sha256)
        return {
          ok: true,
          reused: true,
          file: {
            path: path.slice(1),
            contentType: known.contentType,
            body: new Uint8Array(),
            stored: {
              key: ref.key,
              hash: known.sha256,
              size: ref.size,
              width: known.width,
              height: known.height
            }
          }
        };
      if (ref?.hash) return null;
    }
    const body = path && known ? await previous(path.slice(1)) : null;
    if (!path || !known || !body || sha256(body) !== known.sha256) return null;
    return {
      ok: true,
      reused: true,
      file: { path: path.slice(1), body, contentType: known.contentType }
    };
  }

  private async fetch(key: string): Promise<MediaResult> {
    const reused = await this.reuse(key);
    if (reused) return reused;
    if (this.started >= this.options.maxAssets) {
      return fail("The asset limit for this import was reached.");
    }
    const total = this.options.maxTotalBytes ?? MAX_HOSTED_TOTAL_BYTES;
    if (this.full) return fail(this.totalReason(total));
    this.started += 1;
    const url = new URL(key);
    const own = this.isOwn(url);
    const named = this.isNamed(key);

    let stored: CapturedFile["stored"];
    const destination = this.options.destination;
    const response = await this.limit(() =>
      this.download(key, (contentType, status) => {
        if (!destination) return;
        if (
          status < 200 ||
          status >= 300 ||
          isActiveContent(contentType) ||
          (!named && !mediaClass(contentType))
        )
          return false;
        return async (body) => {
          stored = await describeTransfer(
            destination.prefix + createHash("sha256").update(key).digest("hex"),
            body,
            { store: destination.store, contentType }
          );
        };
      })
    );
    if (!response || response.status < 200 || response.status >= 300) {
      return fail("The file did not download.");
    }
    const contentType = response.contentType || "";
    const kind = mediaClass(contentType);
    const type = essence(contentType);
    if (type === "image/svg+xml") {
      return fail("An SVG file is not copied into the site, so it stays on its host.", false);
    }
    if (!kind && !named) {
      return fail(
        "The response is not an image, font, video, or audio file.",
        !own && !UNTYPED.has(type)
      );
    }
    if (isActiveContent(contentType)) {
      return fail("The file type is not safe to publish on the site.");
    }
    const size = stored?.size ?? response.body.byteLength;
    const cap = this.capFor(contentType);
    if (size > cap) return fail(`The file is larger than the ${megabytes(cap)} limit.`);
    if (kind === "image") {
      const dimensions = stored
        ? stored.width && stored.height
          ? { width: stored.width, height: stored.height }
          : null
        : imageSize(response.body);
      if (
        dimensions &&
        dimensions.width <= TRACKING_PIXEL_SIDE &&
        dimensions.height <= TRACKING_PIXEL_SIDE
      ) {
        return fail("The image is a tracking pixel.", false);
      }
    }
    if (this.bytes + size > total) {
      this.full = true;
      return fail(this.totalReason(total));
    }
    if (destination && !stored) {
      stored = await describeTransfer(
        destination.prefix + createHash("sha256").update(key).digest("hex"),
        streamOf(response.body, contentType).body,
        { store: destination.store, contentType }
      );
      if (this.bytes + size > total) return fail(this.totalReason(total));
    }
    this.bytes += size;
    return {
      ok: true,
      reused: false,
      file: {
        ...(stored ? { stored } : {}),
        path: hostedPath(key, contentType),
        body: stored ? new Uint8Array() : response.body,
        contentType
      }
    };
  }

  private totalReason(total: number): string {
    return `This import reached its ${megabytes(total)} limit for media from other hosts.`;
  }
}

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

function fail(reason: string, report = true): MediaResult {
  return { ok: false, reason, report };
}

function lastSegment(url: URL): string {
  return url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
}

function originOf(sourceUrl: string | undefined): string | null {
  if (!sourceUrl) return null;
  try {
    return new URL(sourceUrl).origin;
  } catch {
    return null;
  }
}
