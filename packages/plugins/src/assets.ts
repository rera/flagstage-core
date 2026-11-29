/** The URL rewrite map and file facts an import writes into the site's source. */
export const ASSET_MAP_PATH = ".flagstage/assets.json";

export type AssetFile = {
  sha256: string;
  bytes: number;
  contentType: string;
  /** Pixels. Set for raster images whose header could be read. */
  width?: number;
  height?: number;
};

/**
 * `urls` maps every address an asset had at its old host to the site path it
 * now has. `files` describes each stored asset by that site path, with a
 * leading slash. Later imports read it to skip downloads, and other systems
 * can use `urls` to redirect or rewrite old links.
 */
export type AssetMap = {
  version: 1;
  urls: Record<string, string>;
  files: Record<string, AssetFile>;
};

export function emptyAssetMap(): AssetMap {
  return { version: 1, urls: {}, files: {} };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Reads the file's text. Anything that is not a version 1 map gives an empty one. */
export function parseAssetMap(text: string | null | undefined): AssetMap {
  const map = emptyAssetMap();
  if (!text) return map;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return map;
  }
  const root = record(parsed);
  if (root.version !== 1) return map;
  for (const [from, to] of Object.entries(record(root.urls))) {
    if (typeof to === "string" && to) map.urls[from] = to;
  }
  for (const [path, raw] of Object.entries(record(root.files))) {
    const file = record(raw);
    if (typeof file.sha256 !== "string" || typeof file.contentType !== "string") continue;
    const bytes = positive(file.bytes) ?? 0;
    const width = positive(file.width);
    const height = positive(file.height);
    map.files[path] = {
      sha256: file.sha256,
      bytes,
      contentType: file.contentType,
      ...(width && height ? { width, height } : {})
    };
  }
  return map;
}

function sorted<T>(input: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(input).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Sorted, so the same map is the same bytes and a snapshot does not change for nothing. */
export function serializeAssetMap(map: AssetMap): string {
  return `${JSON.stringify({ version: 1, urls: sorted(map.urls), files: sorted(map.files) }, null, 2)}\n`;
}
