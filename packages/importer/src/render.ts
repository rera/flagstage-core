import {
  openBrowserFetch,
  type BrowserFetch,
  type BrowserFetchLog,
  type BrowserFetchOptions
} from "./browser-fetch";
import { DEFAULT_CRAWL_CONCURRENCY } from "./crawl";
import type { PageFetch } from "./types";

/**
 * How the crawler reads a page. `browser` renders it in headless Chromium, so
 * content a script adds is imported. `http` reads the HTML the server sends.
 */
export type RenderMode = "browser" | "http";

export const RENDER_MODES: readonly RenderMode[] = ["browser", "http"];

/** The mode the product uses when nothing sets one. */
export const DEFAULT_RENDER_MODE: RenderMode = "browser";

export type RenderOptions = Pick<
  BrowserFetchOptions,
  "concurrency" | "idleTimeoutMs" | "noSandbox" | "guard" | "executablePath" | "recycleAfterPages"
> & {
  mode: RenderMode;
  log?: BrowserFetchLog;
};

/** `browser` or `http`, in any case. Anything else is an error that names the choices. */
export function parseRenderMode(value: string, source = "render mode"): RenderMode {
  const mode = value.trim().toLowerCase();
  if ((RENDER_MODES as readonly string[]).includes(mode)) return mode as RenderMode;
  throw new Error(`${source} must be one of ${RENDER_MODES.join(", ")}, not "${value}".`);
}

export type Renderer = {
  mode: RenderMode;
  /** Reads the pages the crawl imports. Absent in `http` mode, where the plain fetch does. */
  renderPage?: PageFetch;
  /** Crawl workers that keep every renderer busy and still leave some for assets. */
  crawlConcurrency?: number;
  close(): Promise<void>;
};

/** Starts what `mode` needs. In browser mode that is Chromium, which `close` stops. */
export async function openRenderer(options: RenderOptions): Promise<Renderer> {
  if (options.mode === "http") return { mode: "http", close: async () => undefined };
  const browser: BrowserFetch = await openBrowserFetch(options);
  return {
    mode: "browser",
    renderPage: browser.fetch,
    crawlConcurrency: Math.max(DEFAULT_CRAWL_CONCURRENCY, browser.concurrency + 2),
    close: () => browser.close()
  };
}
