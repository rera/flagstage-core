import { downloadAssets, type AssetNote, type AssetRequest } from "../asset-download";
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

export type { AssetNote };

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

type DownloadAsset = Pick<ResolvedAsset, "id" | "file">;

export function assetPath(asset: DownloadAsset): string {
  const name = asset.file?.fileName ?? asset.file?.url?.split("/").pop() ?? "file";
  return `${ASSET_ROOT}/${asset.id}/${safeName(name)}`;
}

/** Collects the assets pages use, then copies each once. */
export class AssetPlan {
  private readonly wanted = new Map<string, DownloadAsset>();
  readonly notes: AssetNote[] = [];
  private copied: string[] = [];
  private readonly linked = new Set<string>();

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
    if (this.mode === "link") {
      this.linked.add(new URL(remote).host);
      return remote;
    }
    if (register) this.wanted.set(id, { id, file: asset.file });
    return `/${assetPath(asset)}`;
  }

  /** Hosts `link` mode left files on. The asset step must not copy from them. */
  linkedHosts(): string[] {
    return [...this.linked].sort();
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

  list(): DownloadAsset[] {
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
      stream?: Parameters<typeof downloadAssets>[2]["stream"];
      save?: (file: CapturedFile) => Promise<CapturedFile>;
    }
  ): Promise<{ files: CapturedFile[]; missing: string[] }> {
    const requests: AssetRequest[] = [];
    for (const asset of this.list()) {
      const url = absoluteFileUrl(asset.file);
      if (!url) continue;
      requests.push({
        id: asset.id,
        url,
        path: assetPath(asset),
        contentType: asset.file?.contentType
      });
    }
    const done = await downloadAssets(requests, fetchPage, options);
    this.notes.push(...done.notes);
    this.copied = done.files.map((file) => file.path);
    return { files: done.files, missing: done.missing };
  }

  /** Old CDN address to site path, for each file the last `download` stored. */
  rewrites(): Array<{ from: string; to: string }> {
    const stored = new Set(this.copied);
    const out: Array<{ from: string; to: string }> = [];
    for (const asset of this.list()) {
      const from = absoluteFileUrl(asset.file);
      if (from && stored.has(assetPath(asset))) out.push({ from, to: `/${assetPath(asset)}` });
    }
    return out;
  }
}
