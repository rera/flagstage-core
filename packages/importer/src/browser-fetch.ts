import type { Browser, BrowserContext } from "playwright-core";

import { MAX_IMPORT_RENDER_IDLE_MS } from "@flagstage/config";
import { MAX_PUBLIC_FETCH_BYTES, publicAddresses } from "@flagstage/core";

import { CRAWLER_USER_AGENT } from "./discover";
import { startGuardProxy, type GuardProxy, type GuardProxyOptions } from "./guard-proxy";
import { publicFetch } from "./public-fetch";
import type { Fetched, PageFetch } from "./types";

export const DEFAULT_RENDER_CONCURRENCY = 4;
export const MAX_RENDER_CONCURRENCY = 16;
export const DEFAULT_RENDER_IDLE_TIMEOUT_MS = 10_000;
export const DEFAULT_RENDER_NAVIGATION_TIMEOUT_MS = 30_000;

/** Pages one import renders at once, kept between 1 and 16. */
export function resolveRenderConcurrency(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) return DEFAULT_RENDER_CONCURRENCY;
  return Math.min(MAX_RENDER_CONCURRENCY, Math.max(1, Math.floor(value)));
}

/**
 * How long a page may keep making requests before it is taken as it is, in
 * milliseconds. At most 60 seconds, the Admin limit. A longer value in
 * `IMPORT_RENDER_TIMEOUT_MS` would let one page that never goes quiet hold a
 * render worker for minutes, and the deadline on a render grows with it.
 */
export function resolveRenderIdleTimeout(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) return DEFAULT_RENDER_IDLE_TIMEOUT_MS;
  return Math.min(MAX_IMPORT_RENDER_IDLE_MS, Math.max(1, Math.floor(value)));
}

export type BrowserFetchLog = {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
};

export type BrowserFetchOptions = {
  /** Pages rendered at once. Clamped to 1–16. Default 4. */
  concurrency?: number;
  /** How long to wait for the page to stop making requests before taking it as it is. Default 10 seconds, at most 60. */
  idleTimeoutMs?: number;
  /** How long to wait for the page to start loading. Default 30 seconds. */
  navigationTimeoutMs?: number;
  /**
   * Start Chromium without its sandbox. Some containers, such as AWS Fargate,
   * cannot create the user namespaces the sandbox needs. Off by default.
   */
  noSandbox?: boolean;
  /** A Chromium to start in place of the one Playwright installed. */
  executablePath?: string;
  /** Sent as `User-Agent`. Defaults to the crawler's token, the same as the plain fetch. */
  userAgent?: string;
  /** Reads a URL the browser cannot render, or fails to. Defaults to the plain public fetch. */
  fallback?: PageFetch;
  /** Largest rendered page to keep. Default 32 MB. */
  maxBytes?: number;
  /**
   * Let the browser download images. Off by default: the crawl copies images
   * on its own, so the browser would fetch each one a second time.
   */
  loadImages?: boolean;
  /** Public-address check settings for every request the browser makes. */
  guard?: GuardProxyOptions;
  log?: BrowserFetchLog;
};

export type BrowserFetchStats = {
  rendered: number;
  fellBack: number;
  /** Requests the browser made to a host that is not a public address. */
  refused: number;
};

export type BrowserFetch = {
  /** Renders one URL and returns the page as it stands after its scripts have run. */
  fetch: PageFetch;
  /** Pages rendered at once. */
  concurrency: number;
  stats(): BrowserFetchStats;
  close(): Promise<void>;
};

export class BrowserUnavailableError extends Error {
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
    super(
      `Browser rendering could not start Chromium (${detail}). Install it with ` +
        "`npx playwright-core install chromium-headless-shell`, or set IMPORT_RENDER=http to read pages without running their scripts."
    );
    this.name = "BrowserUnavailableError";
  }
}

const HTML_TYPE = /html/i;
const MAX_LAUNCH_FAILURES = 3;

/** Waits for a turn when `limit` renders are already running. */
function semaphore(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    async acquire() {
      if (active < limit) {
        active += 1;
        return;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    },
    release() {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

function browserEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "FONTCONFIG_PATH"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

/**
 * A page fetch that renders each page in headless Chromium.
 *
 * Every page is opened in one shared browser context, so scripts, styles, and
 * fonts the pages have in common come from the browser's cache after the
 * first. The page counts as loaded when its network has been quiet for half a
 * second, or after `idleTimeoutMs`, and the result is the DOM at that moment,
 * serialized as HTML. The crawl reads asset links from that HTML, so images and
 * stylesheets a script adds are found.
 *
 * All browser traffic goes through a loopback proxy that applies the public
 * address check to every request, redirect, frame, and WebSocket, and connects
 * to the address it checked. The browser has no other route to the network.
 *
 * The crawl decides which URLs are fetched, including the `robots.txt` rules,
 * so a URL that reaches this function is one the crawl may read. Requests a
 * page makes for its own scripts and data are not filtered by `robots.txt`,
 * the same as in any browser.
 *
 * A page that cannot be rendered is read with `fallback`. A browser that
 * cannot start is an error.
 */
export async function openBrowserFetch(options: BrowserFetchOptions = {}): Promise<BrowserFetch> {
  const concurrency = resolveRenderConcurrency(options.concurrency);
  const idleTimeoutMs = resolveRenderIdleTimeout(options.idleTimeoutMs);
  const navigationTimeoutMs = options.navigationTimeoutMs ?? DEFAULT_RENDER_NAVIGATION_TIMEOUT_MS;
  const userAgent = options.userAgent ?? CRAWLER_USER_AGENT;
  const maxBytes = options.maxBytes ?? MAX_PUBLIC_FETCH_BYTES;
  const fallback = options.fallback ?? publicFetch();
  const turns = semaphore(concurrency);
  const stats: BrowserFetchStats = { rendered: 0, fellBack: 0, refused: 0 };

  let proxy: GuardProxy | undefined;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let starting: Promise<BrowserContext> | undefined;
  let launchFailures = 0;
  let closed = false;

  const launch = async (): Promise<BrowserContext> => {
    let launched: Browser | undefined;
    try {
      const { chromium } = await import("playwright-core");
      proxy ??= await startGuardProxy(options.guard);
      launched = await chromium.launch({
        headless: true,
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
        chromiumSandbox: !options.noSandbox,
        env: browserEnvironment(),
        proxy: { server: proxy.url, bypass: "<-loopback>" },
        args: [
          "--disable-dev-shm-usage",
          "--disable-background-networking",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          ...(options.loadImages ? [] : ["--blink-settings=imagesEnabled=false"])
        ]
      });
      const created = await launched.newContext({
        userAgent,
        serviceWorkers: "block",
        acceptDownloads: false
      });
      created.on("page", (page) => {
        void page.opener().then((opener) => (opener ? page.close() : undefined));
      });
      launched.on("disconnected", () => {
        if (browser === launched) {
          browser = undefined;
          context = undefined;
        }
      });
      browser = launched;
      context = created;
      launchFailures = 0;
      return created;
    } catch (error) {
      launchFailures += 1;
      await launched?.close().catch(() => undefined);
      throw new BrowserUnavailableError(error);
    }
  };

  const ensureContext = async (): Promise<BrowserContext> => {
    if (context) return context;
    starting ??= launch().finally(() => {
      starting = undefined;
    });
    return starting;
  };

  try {
    await ensureContext();
  } catch (error) {
    await proxy?.close().catch(() => undefined);
    throw error;
  }

  // page.content() and response.body() take no timeout, and a script that keeps
  // the main thread busy stalls them for good. Closing the page ends them.
  const renderDeadlineMs = navigationTimeoutMs + 2 * idleTimeoutMs + 5_000;

  const render = async (url: string): Promise<Fetched | null> => {
    const page = await (await ensureContext()).newPage();
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      void page.close().catch(() => undefined);
    }, renderDeadlineMs);
    try {
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: navigationTimeoutMs
      });
      if (!response) return null;
      const status = response.status();
      const type = response.headers()["content-type"] ?? "";
      if (!HTML_TYPE.test(type)) {
        const body = new Uint8Array(await response.body());
        return body.byteLength > maxBytes ? null : { status, body, contentType: type };
      }
      await page.waitForLoadState("networkidle", { timeout: idleTimeoutMs }).catch(() => undefined);
      let html: string;
      try {
        html = await page.content();
      } catch {
        // A script navigated the page while it was being read. Read it again once it has settled.
        await page.waitForLoadState("domcontentloaded", { timeout: idleTimeoutMs });
        html = await page.content();
      }
      const body = new TextEncoder().encode(html);
      if (body.byteLength > maxBytes) return null;
      stats.rendered += 1;
      return { status, body, contentType: "text/html; charset=utf-8" };
    } catch (error) {
      if (timedOut) throw new Error(`The page did not finish rendering in ${renderDeadlineMs} ms.`);
      throw error;
    } finally {
      clearTimeout(deadline);
      await page.close().catch(() => undefined);
    }
  };

  const fetch: PageFetch = async (url) => {
    const target = new URL(url);
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      throw new Error(`${target.origin} is not a public address, so it was not requested.`);
    }
    await publicAddresses(target.hostname, options.guard ?? {}).catch(() => {
      stats.refused += 1;
      throw new Error(`${target.origin} is not a public address, so it was not requested.`);
    });
    await turns.acquire();
    try {
      if (closed) throw new Error("The browser is closed.");
      if (launchFailures < MAX_LAUNCH_FAILURES) {
        try {
          return await render(url);
        } catch (error) {
          options.log?.warn(
            { url, err: error instanceof Error ? error.message.split("\n")[0] : String(error) },
            "page could not be rendered, reading it without scripts"
          );
        }
      }
      stats.fellBack += 1;
      return await fallback(url);
    } finally {
      turns.release();
    }
  };

  return {
    fetch,
    concurrency,
    stats: () => ({ ...stats, refused: stats.refused + (proxy?.refused() ?? 0) }),
    async close() {
      if (closed) return;
      closed = true;
      await context?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
      await proxy?.close().catch(() => undefined);
      options.log?.info(
        { ...stats, refused: stats.refused + (proxy?.refused() ?? 0) },
        "renderer closed"
      );
    }
  };
}
