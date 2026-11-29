import { createHash } from "node:crypto";

import {
  ASSET_MAP_PATH,
  emptyAssetMap,
  parseAssetMap,
  serializeAssetMap,
  type AssetFile,
  type AssetMap
} from "@flagstage/plugins";

import { downloadAssets, type AssetRequest } from "./asset-download";
import { imageSize } from "./image-size";
import type { PreviousSource } from "./interface";
import type { CapturedFile, ImportResult, PageFetch } from "./types";

export const HOSTED_ROOT = "assets/hosted";

const TEXT_FILE = /\.(?:html?|css|xml|rss|atom|json|txt|webmanifest)$/i;
const FRAGMENT = /#.*$/;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

export type RehostOptions = {
  /** The imported site's address. Crawled images keep the address they had on it. */
  sourceUrl?: string;
  /** Other hosts whose files are copied into the site. */
  hosts: readonly string[];
  fetchPage: PageFetch;
  /** The import's asset cap, counting files the importer already stored. */
  maxAssets: number;
  /** The previous snapshot's files. A file already in it is not downloaded again. */
  previous?: PreviousSource;
};

export type RehostOutcome = {
  result: ImportResult;
  map: AssetMap;
  downloaded: number;
  reused: number;
};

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

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function urlPattern(hosts: readonly string[]): RegExp {
  const names = hosts.map(escapeRegex).join("|");
  return new RegExp(`(?:https?:)?//(?:${names})(?![\\w.-])(?:/[^\\s"'<>()\\\\]*)?`, "gi");
}

/** Cuts a match back to the URL: no trailing punctuation, and no HTML-escaped quote after it. */
function trimMatch(raw: string): string {
  const cut = raw.search(/&(?:quot|apos|lt|gt|#0*39);/i);
  return (cut < 0 ? raw : raw.slice(0, cut)).replace(/[.,;:!?]+$/, "");
}

function fetchUrl(raw: string): { key: string; fragment: string } | null {
  const fragment = FRAGMENT.exec(raw)?.[0] ?? "";
  const bare = raw.slice(0, raw.length - fragment.length).replaceAll("&amp;", "&");
  const key = bare.startsWith("//") ? `https:${bare}` : bare;
  try {
    const url = new URL(key);
    if (url.pathname === "/" && !url.search) return null;
  } catch {
    return null;
  }
  return { key, fragment };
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

/** A stable path for an address: the same URL is stored at the same path on every import. */
export function hostedPath(url: string): string {
  const id = createHash("sha256").update(url).digest("hex").slice(0, 10);
  return `${HOSTED_ROOT}/${id}/${safeName(url)}`;
}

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
  const size = imageSize(file.body);
  return {
    sha256: sha256(file.body),
    bytes: file.body.byteLength,
    contentType: file.contentType,
    ...(size ? size : {})
  };
}

/**
 * The asset step every import runs, whatever the source.
 *
 * - Files on the `hosts` the site names are downloaded into the site under
 *   `assets/hosted/`. The path comes from the address, so a re-import writes
 *   the same path. Files with the same bytes are stored once.
 * - Every reference to those addresses is rewritten across pages, templates,
 *   includes, feeds, and stylesheets. An address that did not download is left
 *   as it was and listed in the report.
 * - A file that the previous snapshot already has is read from it. It is not
 *   downloaded again.
 * - `.flagstage/assets.json` records old address to new path, and each image's
 *   size, for the Images plugin and for anything that wants to redirect old links.
 *
 * It does not need to know which importer made the result. An importer that
 * stores files itself can list them in `assetRewrites`.
 */
export async function rehostAssets(
  result: ImportResult,
  options: RehostOptions
): Promise<RehostOutcome> {
  const hosts = normalizeHosts(options.hosts);
  const priorText = await options.previous?.(ASSET_MAP_PATH);
  const prior = priorText ? parseAssetMap(decoder.decode(priorText)) : emptyAssetMap();

  const texts = new Map<string, string>();
  const wanted = new Map<string, string>();
  if (hosts.length > 0) {
    const pattern = urlPattern(hosts);
    for (const file of [...result.pages, ...result.assets]) {
      const text = textOf(file);
      if (text === null) continue;
      texts.set(file.path, text);
      for (const match of text.matchAll(pattern)) {
        const found = fetchUrl(trimMatch(match[0]));
        if (found) wanted.set(found.key, hostedPath(found.key));
      }
    }
  }

  const keys = [...wanted.keys()].sort();
  const reused = new Map<string, CapturedFile>();
  if (options.previous) {
    const previous = options.previous;
    await mapLimited(keys, async (key) => {
      const path = prior.urls[key];
      if (!path) return;
      const known = prior.files[path];
      const body = known ? await previous(path.slice(1)) : null;
      if (body && known && sha256(body) === known.sha256) {
        reused.set(key, { path: path.slice(1), body, contentType: known.contentType });
      }
    });
  }
  const requests: AssetRequest[] = keys
    .filter((key) => !reused.has(key))
    .map((key) => ({ id: key, url: key, path: wanted.get(key) ?? hostedPath(key) }));
  const fetched = await downloadAssets(requests, options.fetchPage, {
    maxAssets: Math.max(0, options.maxAssets - result.assets.length - reused.size)
  });
  const downloaded = new Map(fetched.files.map((file) => [file.path, file]));

  const stored = new Map<string, CapturedFile>();
  const bytesAt = new Map<string, string>();
  const target = new Map<string, string>();
  for (const key of keys) {
    const file = reused.get(key) ?? downloaded.get(wanted.get(key) ?? "");
    if (!file) continue;
    const digest = sha256(file.body);
    const same = bytesAt.get(digest);
    if (same) {
      target.set(key, same);
      continue;
    }
    bytesAt.set(digest, file.path);
    stored.set(file.path, file);
    target.set(key, file.path);
  }

  const pattern = hosts.length > 0 ? urlPattern(hosts) : null;
  const rewrite = (text: string): string =>
    pattern
      ? text.replace(pattern, (whole) => {
          const raw = trimMatch(whole);
          const found = fetchUrl(raw);
          const path = found ? target.get(found.key) : undefined;
          return found && path ? `/${path}${found.fragment}${whole.slice(raw.length)}` : whole;
        })
      : text;
  const rewriteFile = (file: CapturedFile): CapturedFile => {
    const text = texts.get(file.path);
    if (text === undefined) return file;
    const next = rewrite(text);
    return next === text ? file : { ...file, body: encoder.encode(next) };
  };

  const pages = result.pages.map(rewriteFile);
  const assets = [...result.assets.map(rewriteFile), ...stored.values()];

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
  const missingUrls = keys.filter((key) => !target.has(key));

  return {
    map,
    downloaded: fetched.files.length,
    reused: reused.size,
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
