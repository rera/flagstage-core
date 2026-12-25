import type { Browser, BrowserContext, Page, Request, Response } from "playwright-core";

import { MAX_IMPORT_RENDER_IDLE_MS } from "@flagstage/config";
import { MAX_PUBLIC_FETCH_BYTES, publicAddresses } from "@flagstage/core";

import { CRAWLER_USER_AGENT } from "./discover";
import { startGuardProxy, type GuardProxy, type GuardProxyOptions } from "./guard-proxy";
import { publicFetch } from "./public-fetch";
import type { Fetched, PageFetch, FetchRequest, RuntimeRequest } from "./types";

export const DEFAULT_RENDER_CONCURRENCY = 4;
export const MAX_RENDER_CONCURRENCY = 16;
export const DEFAULT_RENDER_IDLE_TIMEOUT_MS = 10_000;
export const DEFAULT_RENDER_NAVIGATION_TIMEOUT_MS = 30_000;
export const DEFAULT_RECYCLE_AFTER_PAGES = 100;
/** Distinct runtime requests listed for one page. The rest are counted. */
export const MAX_RUNTIME_REQUESTS_PER_PAGE = 50;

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
   * Start Chromium without its sandbox. Some containers
   * cannot create the user namespaces the sandbox needs. Off by default.
   */
  noSandbox?: boolean;
  /** A Chromium to start in place of the one Playwright installed. */
  executablePath?: string;
  /** Sent as `User-Agent`. Defaults to the crawler's token, the same as the plain fetch. */
  userAgent?: string;
  /** Reads a URL the browser cannot render, or fails to. Defaults to the plain public fetch. */
  fallback?: PageFetch;
  /**
   * Pages one browser context renders before it is closed and replaced by a
   * fresh one. A context is also replaced after a page fails to render. Default 100.
   */
  recycleAfterPages?: number;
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
  /** Pages read without scripts because the browser could not render them. */
  fellBack: number;
  /** Browser contexts closed and replaced, after their page limit or a failed page. */
  recycled: number;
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
 * Pages are opened in a shared browser context, so scripts, styles, and fonts
 * the pages have in common come from the browser's cache after the first. The
 * context is replaced after `recycleAfterPages` pages and after a page that
 * fails to render, so a long crawl does not carry one context's memory, or a
 * wedged one, to the end. Pages still rendering in the old context finish
 * there. The page counts as loaded when its network has been quiet for half a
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
 * A page that cannot be rendered is read with `fallback`, and the result says
 * so in `rendering`, so the crawl can report it. A browser that cannot start
 * is an error. After 3 failed launches later in the run, every page falls back.
 *
 * Each rendered page lists the requests it made to its own origin for data
 * (fetch, XHR, JSON, API paths) in `rendering.requests`. They are recorded and
 * nothing more: the responses are not kept.
 */
export async function openBrowserFetch(options: BrowserFetchOptions = {}): Promise<BrowserFetch> {
  const concurrency = resolveRenderConcurrency(options.concurrency);
  const idleTimeoutMs = resolveRenderIdleTimeout(options.idleTimeoutMs);
  const navigationTimeoutMs = options.navigationTimeoutMs ?? DEFAULT_RENDER_NAVIGATION_TIMEOUT_MS;
  const userAgent = options.userAgent ?? CRAWLER_USER_AGENT;
  const maxBytes = options.maxBytes ?? MAX_PUBLIC_FETCH_BYTES;
  const fallback = options.fallback ?? publicFetch();
  const turns = semaphore(concurrency);
  const recycleAfterPages = Math.max(
    1,
    Math.floor(options.recycleAfterPages ?? DEFAULT_RECYCLE_AFTER_PAGES) ||
      DEFAULT_RECYCLE_AFTER_PAGES
  );
  const stats: BrowserFetchStats = { rendered: 0, fellBack: 0, recycled: 0, refused: 0 };

  let proxy: GuardProxy | undefined;
  let browser: Browser | undefined;
  let current: Lease | undefined;
  let starting: Promise<Lease> | undefined;
  let launchFailures = 0;
  let closed = false;

  const launchBrowser = async (): Promise<Browser> => {
    const { chromium } = await import("playwright-core");
    proxy ??= await startGuardProxy(options.guard);
    const launched = await chromium.launch({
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
    launched.on("disconnected", () => {
      if (browser === launched) {
        browser = undefined;
        current = undefined;
      }
    });
    return launched;
  };

  const openLease = async (): Promise<Lease> => {
    try {
      browser ??= await launchBrowser();
      const context = await browser.newContext({
        userAgent,
        serviceWorkers: "block",
        acceptDownloads: false
      });
      context.on("page", (page) => {
        void page.opener().then((opener) => (opener ? page.close() : undefined));
      });
      launchFailures = 0;
      current = { context, active: 0, served: 0, retired: false };
      return current;
    } catch (error) {
      launchFailures += 1;
      const broken = browser;
      browser = undefined;
      current = undefined;
      await broken?.close().catch(() => undefined);
      throw new BrowserUnavailableError(error);
    }
  };

  const ensureLease = async (): Promise<Lease> => {
    if (current && !current.retired) return current;
    starting ??= openLease().finally(() => {
      starting = undefined;
    });
    return starting;
  };

  const closeLease = (lease: Lease) => void lease.context.close().catch(() => undefined);

  const retire = (lease: Lease) => {
    if (lease.retired) return;
    lease.retired = true;
    stats.recycled += 1;
  };

  const acquireLease = async (): Promise<Lease> => {
    for (;;) {
      const lease = await ensureLease();
      if (lease.retired) continue;
      lease.active += 1;
      lease.served += 1;
      if (lease.served >= recycleAfterPages) retire(lease);
      return lease;
    }
  };

  const releaseLease = (lease: Lease, failed: boolean) => {
    lease.active -= 1;
    if (failed) retire(lease);
    if (lease.retired && lease.active === 0) closeLease(lease);
  };

  try {
    await ensureLease();
  } catch (error) {
    await proxy?.close().catch(() => undefined);
    throw error;
  }

  // Page evaluation has no timeout. A script that keeps
  // the main thread busy can stall it until the page closes.
  const renderDeadlineMs = navigationTimeoutMs + 2 * idleTimeoutMs + 5_000;

  const renderIn = async (
    context: BrowserContext,
    url: string,
    request?: FetchRequest
  ): Promise<Fetched | null> => {
    const page = await context.newPage();
    const runtime = recordRuntimeRequests(page, new URL(url).origin);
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
        // The crawler can discard an error from its headers alone. Re-fetching
        // it would repeat a failed request and could change its status.
        if (status >= 400 && request?.stream?.(type, status) === false)
          return { status, contentType: type, body: new Uint8Array() };
        // Playwright buffers response.body() before a size check can run.
        return fallback(url, {
          ...request,
          maxBytes: (type) => Math.min(maxBytes, request?.maxBytes?.(type) ?? maxBytes)
        });
      }
      await page.waitForLoadState("networkidle", { timeout: idleTimeoutMs }).catch(() => undefined);
      const limit = Math.min(maxBytes, request?.maxBytes?.(type) ?? maxBytes);
      // Check the same serialization we return, before Playwright copies it to Node.
      const read = () =>
        page.evaluate((budget) => {
          const doctype = document.doctype
            ? new XMLSerializer().serializeToString(document.doctype)
            : "";
          const html = doctype + (document.documentElement?.outerHTML ?? "");
          if (html.length > budget || new Blob([html]).size > budget) return null;
          return html;
        }, limit);
      let html: string | null;
      try {
        html = await read();
      } catch {
        // A script navigated the page while it was being read. Read it again once it has settled.
        await page.waitForLoadState("domcontentloaded", { timeout: idleTimeoutMs });
        html = await read();
      }
      if (html === null || Buffer.byteLength(html) > limit) return null;
      const body = new TextEncoder().encode(html);
      stats.rendered += 1;
      const { requests, omitted } = runtime.result();
      return {
        status,
        body,
        contentType: "text/html; charset=utf-8",
        rendering: {
          rendered: true,
          requests,
          ...(omitted > 0 ? { requestsOmitted: omitted } : {})
        }
      };
    } catch (error) {
      if (timedOut) throw new Error(`The page did not finish rendering in ${renderDeadlineMs} ms.`);
      throw error;
    } finally {
      clearTimeout(deadline);
      await page.close().catch(() => undefined);
    }
  };

  const render = async (url: string, request?: FetchRequest): Promise<Fetched | null> => {
    const lease = await acquireLease();
    let failed = false;
    try {
      return await renderIn(lease.context, url, request);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      releaseLease(lease, failed);
    }
  };

  const fetch: PageFetch = async (url, request) => {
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
      let reason = `Chromium failed to start ${launchFailures} times.`;
      if (launchFailures < MAX_LAUNCH_FAILURES) {
        try {
          return await render(url, request);
        } catch (error) {
          reason =
            error instanceof Error
              ? error.message.split("\n")[0] || "Render failed."
              : String(error);
          options.log?.warn(
            { url, err: reason },
            "page could not be rendered, reading it without scripts"
          );
        }
      }
      stats.fellBack += 1;
      const fetched = await fallback(url, request);
      return fetched ? { ...fetched, rendering: { rendered: false, reason } } : null;
    } finally {
      turns.release();
    }
  };

  const currentStats = (): BrowserFetchStats => ({
    ...stats,
    refused: stats.refused + (proxy?.refused() ?? 0)
  });

  return {
    fetch,
    concurrency,
    stats: currentStats,
    async close() {
      if (closed) return;
      closed = true;
      await current?.context.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
      await proxy?.close().catch(() => undefined);
      options.log?.info(currentStats(), "renderer closed");
    }
  };
}

/** A browser context and the pages using it. `retired` means no new page opens in it. */
type Lease = {
  context: BrowserContext;
  active: number;
  served: number;
  retired: boolean;
};

const STATIC_TYPES = new Set(["document", "image", "stylesheet", "font", "media", "script"]);
/** Longest recorded request path. A longer one is cut. */
export const MAX_RUNTIME_PATH_LENGTH = 512;
const API_PATH = /(^|\/)(api|graphql|wp-json|rest|ajax)(\/|$)|\/_next\/data\//i;

/**
 * Listens on a page for the requests it makes to its own origin for data. The
 * page's origin is the one its latest top-level navigation went to, so a
 * redirect to another host does not turn that host's requests into third-party
 * ones. Queries and path parameters such as `;jsessionid=...` are dropped,
 * because they can carry tokens, and a path is cut at 512 characters.
 *
 * A listener that throws would surface as an error in the page's render, so
 * a request that cannot be read is skipped.
 */
function recordRuntimeRequests(page: Page, requestedOrigin: string) {
  let origin = requestedOrigin;
  const found = new Map<string, RuntimeRequest>();
  let omitted = 0;
  const add = (request: Request, via: RuntimeRequest["via"]) => {
    let target: URL;
    try {
      target = new URL(request.url());
    } catch {
      return;
    }
    if (target.origin !== origin) return;
    const path = target.pathname.replace(/;[^/]*/g, "").slice(0, MAX_RUNTIME_PATH_LENGTH) || "/";
    const key = `${request.method()} ${path}`;
    if (found.has(key)) return;
    if (found.size >= MAX_RUNTIME_REQUESTS_PER_PAGE) {
      omitted += 1;
      return;
    }
    found.set(key, { method: request.method(), path, via });
  };
  page.on("request", (request) => {
    try {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        origin = new URL(request.url()).origin;
        return;
      }
      const type = request.resourceType();
      if (type === "fetch" || type === "xhr") return add(request, type);
      if (!STATIC_TYPES.has(type) && API_PATH.test(new URL(request.url()).pathname)) {
        add(request, "api-path");
      }
    } catch {
      // Recording is best effort and must not fail the render.
    }
  });
  page.on("response", (response: Response) => {
    try {
      const request = response.request();
      if (STATIC_TYPES.has(request.resourceType())) return;
      if (/json/i.test(response.headers()["content-type"] ?? "")) add(request, "json");
    } catch {
      // Recording is best effort and must not fail the render.
    }
  });
  return { result: () => ({ requests: [...found.values()], omitted }) };
}
