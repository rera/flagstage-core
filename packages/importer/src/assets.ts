import { createHash } from "node:crypto";

import {
  ASSET_MAP_PATH,
  emptyAssetMap,
  serializeAssetMap,
  type AssetFile,
  type AssetMap
} from "@flagstage/plugins";

import { verifiedChunks } from "@flagstage/storage";
import { cssParts, scanCss } from "./css-stream";
import {
  captureFileKey,
  describeTransfer,
  isDownload,
  readCapturedText,
  stageText,
  needsRewrite
} from "./capture";
import { imageSize } from "./image-size";
import type { PreviousSource } from "./interface";
import {
  HOSTED_ROOT,
  MediaDownloads,
  hostedPath,
  normalizeHosts,
  trimMatch,
  urlPattern,
  type MediaResult
} from "./media";
import { mapMediaRefs, mediaRefsIn, type MediaKind } from "./media-refs";
import type { CapturedFile, ImportResult, PageFetch } from "./types";

export { HOSTED_ROOT, hostedPath, normalizeHosts };

const TEXT_FILE = /\.(?:html?|css|xml|rss|atom|json|txt|webmanifest)$/i;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

export type RehostOptions = {
  destination?: { store: import("@flagstage/storage").BlobStore; prefix: string };
  /** The imported site's address. Crawled images keep the address they had on it. */
  sourceUrl?: string;
  /** Hosts whose files are all copied into the site, as the site's settings name them. */
  hosts: readonly string[];
  /** Hosts nothing is copied from. Wins over `hosts`. */
  skipHosts?: readonly string[];
  fetchPage: PageFetch;
  /** The import's asset cap, counting files the importer already stored. */
  maxAssets: number;
  /** The previous snapshot's files. A file already in it is not downloaded again. */
  previous?: PreviousSource;
  /**
   * The downloads of this import, when the crawl already started them. Built
   * from the same settings as the other options. Without it the asset step
   * makes its own and downloads everything now.
   */
  media?: MediaDownloads;
};

export type RehostOutcome = {
  result: ImportResult;
  map: AssetMap;
  downloaded: number;
  reused: number;
};

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function textOf(file: CapturedFile): string | null {
  if (file.path.startsWith(".flagstage/") || !TEXT_FILE.test(file.path)) return null;
  try {
    return decoder.decode(file.body);
  } catch {
    return null;
  }
}

async function mapLimited<T, U>(items: readonly T[], fn: (item: T) => Promise<U>): Promise<U[]> {
  const out = new Array<U>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(6, items.length)) }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        out[index] = await fn(items[index] as T);
      }
    })
  );
  return out;
}

function describe(file: CapturedFile): AssetFile {
  const size = file.stored
    ? { width: file.stored.width, height: file.stored.height }
    : imageSize(file.body);
  return {
    sha256: file.stored?.hash ?? sha256(file.body),
    bytes: file.stored?.size ?? file.body.byteLength,
    contentType: file.contentType,
    ...(size ? size : {})
  };
}

function mediaKindOf(path: string): MediaKind | null {
  if (/\.html?$/i.test(path)) return "html";
  if (/\.css$/i.test(path)) return "css";
  if (/\.(?:xml|rss|atom)$/i.test(path)) return "xml";
  if (/\.webmanifest$/i.test(path)) return "manifest";
  return null;
}

/**
 * The asset step every import runs, whatever the source.
 *
 * - Media that pages, templates, and stylesheets load from any host is
 *   downloaded into the site under `assets/hosted/`: `img`, `source`,
 *   `video`, and `audio` sources, `srcset` and the lazy-loading `data-*`
 *   attributes, a video's poster, share images and icons in the head, and
 *   `url()` in styles. A link to another site is not media and is left alone.
 *   Only responses that say they are an image, font, video, or audio file are
 *   kept. Files from a host the site names in `hosts` are kept whatever they
 *   are, other than active content, and are found wherever their address
 *   appears. A host in `skipHosts` is never copied.
 * - Every reference to a copied address is rewritten across pages, templates,
 *   includes, feeds, and stylesheets, `srcset` entries and `data-*`
 *   attributes included. An address that did not download is left as it was
 *   and listed in the report.
 * - A file that the previous snapshot already has is read from it. It is not
 *   downloaded again.
 * - `.flagstage/assets.json` records old address to new path, and each image's
 *   size, for the Images plugin and for anything that wants to redirect old links.
 *
 * It does not need to know which importer made the result. An importer that
 * stores files itself can list them in `assetRewrites`, and one that keeps
 * files on their host on purpose can list that host in `linkedHosts`.
 */
export async function rehostAssets(
  result: ImportResult,
  options: RehostOptions
): Promise<RehostOutcome> {
  const media =
    options.media ??
    new MediaDownloads({
      ...options,
      maxAssets: Math.max(0, options.maxAssets - result.assets.length)
    });
  const prior = await media.priorMap();
  const linked = new Set(normalizeHosts(result.linkedHosts ?? []));
  for (const host of media.hosts) linked.delete(host);
  const addressOf = (raw: string) => {
    const found = media.address(raw);
    if (!found) return null;
    return linked.has(new URL(found.key).host) ? null : found;
  };

  const destination = options.destination;
  const pageSet = new Set(result.pages);
  const editable = async (file: CapturedFile) =>
    file.stored &&
    destination &&
    !/\.css$/i.test(file.path) &&
    (pageSet.has(file) || !isDownload(file)) &&
    !file.path.startsWith(".flagstage/") &&
    (needsRewrite(file.path, file.stored.size) ||
      (/\.html?$/i.test(file.path) && pageSet.has(file)))
      ? readCapturedText(destination.store, file)
      : file;
  const wanted = new Set<string>();
  const pattern = media.hosts.size > 0 ? urlPattern([...media.hosts]) : null;
  const binary = new Set<CapturedFile>();
  function stylesheet(file: CapturedFile) {
    if (
      !destination ||
      !file.stored ||
      !/\.css$/i.test(file.path) ||
      file.path.startsWith(".flagstage/")
    )
      return null;
    return cssParts(verifiedChunks(destination.store, file.stored));
  }
  function scan(text: string, kind: MediaKind | null) {
    for (const match of pattern ? text.matchAll(pattern) : []) {
      const found = addressOf(trimMatch(match[0]).replaceAll("&amp;", "&"));
      if (found) wanted.add(found.key);
    }
    if (!kind) return;
    for (const raw of mediaRefsIn(text, kind)) {
      const found = addressOf(raw);
      if (found) wanted.add(found.key);
    }
  }

  for (const file of [...result.pages, ...result.assets]) {
    const parts = stylesheet(file);
    if (parts) {
      if (!(await scanCss(parts, (part) => scan(part, "css")))) binary.add(file);
    } else {
      const text = textOf(await editable(file));
      if (text !== null) scan(text, mediaKindOf(file.path));
    }
  }
  const keys = [...wanted].sort();
  const outcomes = new Map<string, MediaResult>();
  await mapLimited(keys, async (key) => {
    outcomes.set(key, await media.request(key));
  });
  if (!options.media) await media.close();

  let room = Math.max(0, options.maxAssets - result.assets.length);
  let downloaded = 0;
  let reused = 0;
  const stored = new Map<string, CapturedFile>();
  const bytesAt = new Map<string, string>();
  const target = new Map<string, string>();
  const missingUrls: string[] = [];
  for (const key of keys) {
    const outcome = outcomes.get(key);
    if (!outcome?.ok) {
      if (outcome?.report !== false) missingUrls.push(key);
      continue;
    }
    if (outcome.reused) reused += 1;
    else downloaded += 1;
    const file = outcome.file;
    const digest = file.stored?.hash ?? sha256(file.body);
    const same = bytesAt.get(digest);
    if (same) {
      target.set(key, same);
      continue;
    }
    if (room <= 0) {
      missingUrls.push(key);
      continue;
    }
    room -= 1;
    bytesAt.set(digest, file.path);
    stored.set(file.path, file);
    target.set(key, file.path);
  }

  const rewriteRef = (raw: string): string | null => {
    const found = addressOf(raw);
    const path = found ? target.get(found.key) : undefined;
    return found && path ? `/${path}${found.fragment}` : null;
  };
  const rewriteNamed = (text: string): string =>
    pattern
      ? text.replace(pattern, (whole) => {
          const raw = trimMatch(whole);
          const found = addressOf(raw.replaceAll("&amp;", "&"));
          const path = found ? target.get(found.key) : undefined;
          return found && path ? `/${path}${found.fragment}${whole.slice(raw.length)}` : whole;
        })
      : text;
  const rewriteFile = (file: CapturedFile): CapturedFile => {
    const text = textOf(file);
    if (text === null) return file;
    const kind = mediaKindOf(file.path);
    const next = rewriteNamed(
      kind ? mapMediaRefs(text, kind, rewriteRef, { links: kind === "html" }) : text
    );
    return next === text ? file : { ...file, body: encoder.encode(next) };
  };

  async function rewriteFiles(files: CapturedFile[]) {
    const out: CapturedFile[] = [];
    for (const file of files) {
      const parts = target.size && !binary.has(file) ? stylesheet(file) : null;
      if (parts && destination) {
        async function* rewritten(input: AsyncIterable<string>) {
          for await (const part of input)
            yield encoder.encode(rewriteNamed(mapMediaRefs(part, "css", rewriteRef)));
        }
        const key = captureFileKey(destination.prefix, file.path);
        const stored = await describeTransfer(key, rewritten(parts), {
          store: destination.store,
          contentType: file.contentType
        });
        out.push({ ...file, stored });
        continue;
      }
      const loaded = await editable(file);
      const next = rewriteFile(loaded);
      out.push(
        loaded === file
          ? next
          : next === loaded || !destination
            ? file
            : await stageText(destination, next)
      );
    }
    return out;
  }
  const pages = await rewriteFiles(result.pages);
  const assets = [...(await rewriteFiles(result.assets)), ...stored.values()];

  const map = emptyAssetMap();
  const present = new Set(assets.map((file) => `/${file.path}`));
  for (const [from, to] of Object.entries(prior.urls)) if (present.has(to)) map.urls[from] = to;
  for (const item of result.assetRewrites ?? []) map.urls[item.from] = item.to;
  for (const [key, path] of target) map.urls[key] = `/${path}`;
  const origin = parseOrigin(options.sourceUrl);
  for (const file of assets) {
    const path = `/${file.path}`;
    const hosted = file.path.startsWith(`${HOSTED_ROOT}/`);
    const image = file.contentType.startsWith("image/");
    if (!image && !hosted) continue;
    map.files[path] = describe(file);
    if (origin && image && !hosted && !file.path.startsWith("assets/contentful/")) {
      map.urls[`${origin}${path}`] ??= path;
    }
  }

  const mapFile: CapturedFile[] =
    Object.keys(map.urls).length + Object.keys(map.files).length > 0
      ? [
          {
            path: ASSET_MAP_PATH,
            body: encoder.encode(serializeAssetMap(map)),
            contentType: "application/json"
          }
        ]
      : [];

  return {
    map,
    downloaded,
    reused,
    result: {
      ...result,
      pages: [...pages.filter((file) => file.path !== ASSET_MAP_PATH), ...mapFile],
      assets,
      report: {
        ...result.report,
        missingAssets: [...result.report.missingAssets, ...missingUrls]
      },
      stats: { ...result.stats, assets: assets.length }
    }
  };
}

function parseOrigin(sourceUrl: string | undefined): string | null {
  if (!sourceUrl) return null;
  try {
    return new URL(sourceUrl).origin;
  } catch {
    return null;
  }
}
