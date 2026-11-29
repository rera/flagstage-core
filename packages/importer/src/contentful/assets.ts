import type { ContentGraph } from "./graph";
import type { ResolvedAsset } from "./locale";
import type { CapturedFile, PageFetch } from "../types";

/**
 * Assets and the Images API.
 *
 * `rehost` copies each referenced file into the site under
 * `assets/contentful/<asset id>/<file name>`. The asset ID is stable, so a
 * re-import writes the same path and does not duplicate. The original file is
 * copied. Images API transforms (resize, format) are a delivery feature of
 * Contentful's CDN and do not apply to a copy.
 *
 * `link` keeps the file on Contentful's CDN and adds Images API parameters
 * for responsive `srcset` widths.
 */

export const ASSET_ROOT = "assets/contentful";
export const IMAGE_WIDTHS = [480, 960, 1440] as const;

export type AssetNote = { id: string; reason: string };

export function absoluteFileUrl(file: { url?: string } | undefined): string | undefined {
  const url = file?.url;
  if (!url) return undefined;
  if (url.startsWith("//")) return `https:${url}`;
  if (/^https?:\/\//i.test(url)) return url;
  return undefined;
}

/**
 * Files are only downloaded from Contentful's asset hosts, so a response from
 * the API cannot point the importer at another server. An operator who aims
 * the importer at a mock with `FLAGSTAGE_CONTENTFUL_API_BASE` lifts that.
 */
export function isContentfulHost(
  url: string,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (env.FLAGSTAGE_CONTENTFUL_API_BASE?.trim()) return true;
  try {
    return /(^|\.)ctfassets\.net$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Embargoed assets are served from a secure host and need a signed URL. They are secured content and are not imported. */
export function isSecured(url: string): boolean {
  try {
    return /(^|\.)secure\.ctfassets\.net$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function isImage(asset: ResolvedAsset): boolean {
  return (asset.file?.contentType ?? "").startsWith("image/");
}

function safeName(value: string): string {
  const cleaned = value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "file";
}

export function assetPath(asset: ResolvedAsset): string {
  const name = asset.file?.fileName ?? asset.file?.url?.split("/").pop() ?? "file";
  return `${ASSET_ROOT}/${asset.id}/${safeName(name)}`;
}

/** Collects the assets pages use, then copies each once. */
export class AssetPlan {
  private readonly wanted = new Map<string, ResolvedAsset>();
  readonly notes: AssetNote[] = [];

  constructor(
    private readonly graph: ContentGraph,
    readonly mode: "rehost" | "link"
  ) {}

  /** The URL a page should use for this asset. Registers the asset for download in `rehost` mode. */
  url(id: string): string | undefined {
    return this.resolve(id, true);
  }

  /** The same URL without registering a download. Use it to ask whether an asset can be shown. */
  peek(id: string): string | undefined {
    return this.resolve(id, false);
  }

  private resolve(id: string, register: boolean): string | undefined {
    const asset = this.graph.asset(id);
    if (!asset?.file) return undefined;
    const remote = absoluteFileUrl(asset.file);
    if (!remote) return undefined;
    if (!isContentfulHost(remote)) {
      if (!this.notes.some((note) => note.id === id)) {
        this.notes.push({
          id,
          reason: "The file is not hosted by Contentful, so it was not imported."
        });
      }
      return undefined;
    }
    if (isSecured(remote)) {
      if (!this.notes.some((note) => note.id === id)) {
        this.notes.push({ id, reason: "The asset is embargoed, so it was not imported." });
      }
      return undefined;
    }
    if (this.mode === "link") return remote;
    if (register) this.wanted.set(id, asset);
    return `/${assetPath(asset)}`;
  }

  /** `srcset` for an image. Only meaningful in `link` mode, where the CDN resizes. */
  srcset(id: string): string | undefined {
    if (this.mode !== "link") return undefined;
    const asset = this.graph.asset(id);
    const remote = absoluteFileUrl(asset?.file);
    if (!asset || !remote || !isImage(asset)) return undefined;
    const width = asset.file?.details?.image?.width ?? Infinity;
    return IMAGE_WIDTHS.filter((candidate) => candidate <= width)
      .map((candidate) => `${remote}?w=${candidate} ${candidate}w`)
      .join(", ");
  }

  get count(): number {
    return this.wanted.size;
  }

  list(): ResolvedAsset[] {
    return [...this.wanted.values()].sort((left, right) => (left.id < right.id ? -1 : 1));
  }

  /**
   * Downloads each wanted asset through the importer's page fetch. A failed
   * download keeps the page and leaves the Contentful URL in `notes`.
   */
  async download(
    fetchPage: PageFetch,
    options: {
      maxAssets: number;
      concurrency?: number;
      save?: (file: CapturedFile) => Promise<CapturedFile>;
    }
  ): Promise<{ files: CapturedFile[]; missing: string[] }> {
    const list = this.list();
    const files: CapturedFile[] = [];
    const missing: string[] = [];
    let next = 0;
    const workers = Math.max(1, Math.min(options.concurrency ?? 6, list.length));
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (next < list.length) {
          const index = next;
          next += 1;
          const asset = list[index];
          if (!asset) continue;
          if (index >= options.maxAssets) {
            this.notes.push({
              id: asset.id,
              reason: "The asset limit for this import was reached."
            });
            missing.push(`/${assetPath(asset)}`);
            continue;
          }
          const url = absoluteFileUrl(asset.file);
          if (!url) continue;
          try {
            const response = await fetchPage(url);
            if (!response || response.status >= 400) {
              this.notes.push({ id: asset.id, reason: "The file did not download." });
              missing.push(`/${assetPath(asset)}`);
              continue;
            }
            const file: CapturedFile = {
              path: assetPath(asset),
              body: response.body,
              contentType: asset.file?.contentType || response.contentType
            };
            files.push(options.save ? await options.save(file) : file);
          } catch {
            this.notes.push({ id: asset.id, reason: "The file did not download." });
            missing.push(`/${assetPath(asset)}`);
          }
        }
      })
    );
    files.sort((left, right) => (left.path < right.path ? -1 : 1));
    return { files, missing };
  }
}
