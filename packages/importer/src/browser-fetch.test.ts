import { connect } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startGuardProxy } from "./guard-proxy";
import {
  openBrowserFetch,
  resolveRenderConcurrency,
  resolveRenderIdleTimeout,
  type BrowserFetch,
  type BrowserFetchOptions
} from "./browser-fetch";
import { crawlSite } from "./crawl";
import { startRenderFixture, type RenderFixture } from "./browser-fixture";
import { publicFetch } from "./public-fetch";

const LOCAL = { FLAGSTAGE_ALLOW_PRIVATE_FETCH: "1" };
const TEXT = new TextDecoder();

async function chromiumAvailable(): Promise<boolean> {
  try {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch();
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

const available = await chromiumAvailable();
if (!available && process.env.CI) {
  throw new Error("Chromium is not installed. Run `npx playwright install chromium` first.");
}

const GUARD_RESOLVE = async (host: string) => {
  if (host === "public.test") return [{ address: "203.0.113.10", family: 4 }];
  if (host === "internal.test") return [{ address: "10.0.0.5", family: 4 }];
  return [];
};

describe("resolveRenderConcurrency", () => {
  it("defaults to 4 and keeps the value between 1 and 16", () => {
    expect(resolveRenderConcurrency(undefined)).toBe(4);
    expect(resolveRenderConcurrency(Number.NaN)).toBe(4);
    expect(resolveRenderConcurrency(0)).toBe(1);
    expect(resolveRenderConcurrency(-3)).toBe(1);
    expect(resolveRenderConcurrency(7.9)).toBe(7);
    expect(resolveRenderConcurrency(500)).toBe(16);
  });
});

describe("guard proxy", () => {
  it("refuses a private host for plain requests and tunnels, and passes a public one", async () => {
    const fixture = await startRenderFixture();
    const proxy = await startGuardProxy({
      resolve: GUARD_RESOLVE,
      env: {},
      connect: (_address, port) =>
        connect({ host: "127.0.0.1", port: port === 80 ? fixture.port : port })
    });
    try {
      const proxied = new URL(proxy.url);

      const { request } = await import("node:http");
      const get = (target: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const outgoing = request(
            {
              host: proxied.hostname,
              port: proxied.port,
              path: target,
              headers: { host: new URL(target).host }
            },
            (response) => {
              const chunks: Buffer[] = [];
              response.on("data", (chunk: Buffer) => chunks.push(chunk));
              response.on("end", () =>
                resolve({
                  status: response.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString()
                })
              );
            }
          );
          outgoing.on("error", reject);
          outgoing.end();
        });

      const allowed = await get("http://public.test/data.json");
      expect(allowed).toEqual({ status: 200, body: '{"ok":true}' });
      const refused = await get("http://internal.test/secret");
      expect(refused.status).toBe(403);
      expect(proxy.refused()).toBe(1);

      const tunnel = (host: string) =>
        new Promise<string>((resolve, reject) => {
          const socket = connect({ host: proxied.hostname, port: Number(proxied.port) }, () => {
            socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
          });
          socket.once("data", (chunk) => {
            resolve(chunk.toString().split("\r\n")[0] ?? "");
            socket.destroy();
          });
          socket.once("error", reject);
        });
      expect(await tunnel("internal.test")).toMatch(/403/);
      expect(await tunnel("unknown.test")).toMatch(/403/);
      expect(proxy.refused()).toBe(3);
    } finally {
      await proxy.close();
      await fixture.close();
    }
  });
});

describe.skipIf(!available)("browser fetch", () => {
  let fixture: RenderFixture;
  let browser: BrowserFetch;
  const options: BrowserFetchOptions = {
    concurrency: 3,
    idleTimeoutMs: 5_000,
    noSandbox: Boolean(process.env.CI),
    guard: { env: LOCAL },
    fallback: publicFetch({ env: LOCAL })
  };

  beforeAll(async () => {
    fixture = await startRenderFixture();
    browser = await openBrowserFetch(options);
  });

  afterAll(async () => {
    await browser?.close();
    await fixture?.close();
  });

  it("captures content a script adds, which the plain fetch misses", async () => {
    const plain = await publicFetch({ env: LOCAL })(fixture.origin);
    const plainHtml = TEXT.decode(plain?.body);
    expect(plainHtml).not.toContain("Client rendered trails");
    expect(plainHtml).not.toContain("/p/one");

    const rendered = await browser.fetch(fixture.origin);
    expect(rendered?.status).toBe(200);
    expect(rendered?.contentType).toMatch(/^text\/html/);
    const html = TEXT.decode(rendered?.body ?? new Uint8Array());
    expect(html).toContain("<h1>Client rendered trails</h1>");
    expect(html).toContain('href="/p/one"');
    expect(html).toContain('src="/img/hero.png"');
  });

  it("records the data a page asks its own origin for, and not the page, scripts, or images", async () => {
    const rendered = await browser.fetch(fixture.origin);
    expect(rendered?.rendering).toEqual({
      rendered: true,
      requests: [{ method: "GET", path: "/api/items", via: "fetch" }]
    });
  });

  it("lists a repeated request once", async () => {
    const result = await browser.fetch(`${fixture.origin}/busy`);
    expect(result?.rendering?.rendered && result.rendering.requests).toEqual([
      { method: "GET", path: "/ping", via: "fetch" }
    ]);
  });

  it("sends the crawler user agent", async () => {
    await browser.fetch(`${fixture.origin}/p/one`);
    const agents = new Set(fixture.pageAgents);
    expect([...agents]).toEqual(["FlagstageCrawler"]);
  });

  it("imports client-rendered pages and discovers the assets a script adds", async () => {
    const options = (renderPage?: typeof browser.fetch) => ({
      sourceUrl: fixture.origin,
      appOrigin: "http://app.example.com",
      siteId: "site-render",
      caps: { maxPages: 10, maxAssets: 10, maxDepth: 3 },
      fetchPage: publicFetch({ env: LOCAL }),
      hostIntervalMs: 0,
      ...(renderPage ? { renderPage } : {})
    });

    const plain = await crawlSite(options());
    expect(plain.pages.map((page) => page.path)).toEqual(["index.html"]);
    expect(plain.assets.map((asset) => asset.path)).toEqual(["app.js"]);

    const result = await crawlSite(options(browser.fetch));
    const paths = result.pages.map((page) => page.path).sort();
    expect(paths).toEqual(["index.html", "p/one/index.html", "p/two/index.html"]);
    const home = TEXT.decode(result.pages.find((page) => page.path === "index.html")?.body);
    expect(home).toContain("Client rendered trails");
    const detail = TEXT.decode(result.pages.find((page) => page.path === "p/one/index.html")?.body);
    expect(detail).toContain("Client rendered detail one");
    expect(result.assets.map((asset) => asset.path).sort()).toEqual(["app.js", "img/hero.png"]);
    const hero = result.assets.find((asset) => asset.path === "img/hero.png");
    expect(hero?.body.byteLength).toBeGreaterThan(0);
  });

  it("does not fetch a page robots.txt disallows", async () => {
    const before = fixture.requests.filter((path) => path === "/private").length;
    await crawlSite({
      sourceUrl: fixture.origin,
      appOrigin: "http://app.example.com",
      siteId: "site-robots",
      caps: { maxPages: 10, maxAssets: 10, maxDepth: 3 },
      fetchPage: publicFetch({ env: LOCAL }),
      renderPage: browser.fetch,
      urls: [`${fixture.origin}/private`, `${fixture.origin}/p/one`],
      hostIntervalMs: 0
    });
    expect(fixture.requests.filter((path) => path === "/private").length).toBe(before);
  });

  it("never renders more pages at once than its concurrency", async () => {
    const results = await Promise.all(
      Array.from({ length: 9 }, (_, index) => browser.fetch(`${fixture.origin}/slow/${index}`))
    );
    expect(results.every((result) => result?.status === 200)).toBe(true);
    expect(fixture.peakSlow()).toBeGreaterThan(1);
    expect(fixture.peakSlow()).toBeLessThanOrEqual(3);
  });

  it("takes a page that never goes quiet once the idle timeout passes", async () => {
    const busy = await openBrowserFetch({ ...options, idleTimeoutMs: 600 });
    try {
      const started = Date.now();
      const result = await busy.fetch(`${fixture.origin}/busy`);
      expect(TEXT.decode(result?.body)).toContain("Rendered while busy");
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      await busy.close();
    }
  });

  it("gives up on a page whose script never yields, reads it without scripts, and keeps rendering", async () => {
    const spinning = await openBrowserFetch({
      ...options,
      idleTimeoutMs: 500,
      navigationTimeoutMs: 2_000
    });
    try {
      const started = Date.now();
      const result = await spinning.fetch(`${fixture.origin}/spin`);
      expect(TEXT.decode(result?.body)).toContain("Spins after load");
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(result?.rendering).toMatchObject({ rendered: false });
      expect(spinning.stats()).toMatchObject({ fellBack: 1, recycled: 1 });
      const next = await spinning.fetch(`${fixture.origin}/p/one`);
      expect(TEXT.decode(next?.body)).toContain("Client rendered detail one");
      expect(next?.rendering?.rendered).toBe(true);
    } finally {
      await spinning.close();
    }
  });

  it("discards a missing page without requesting it again for streaming", async () => {
    const result = await browser.fetch(`${fixture.origin}/missing-page`, {
      stream: (_type, status) => (status >= 400 ? false : undefined)
    });
    expect(result?.status).toBe(404);
    expect(result?.body.byteLength).toBe(0);
    expect(fixture.requests.filter((path) => path === "/missing-page")).toHaveLength(1);
  });

  it("returns a non-HTML response as it is and reads a download without the browser", async () => {
    const before = browser.stats().fellBack;
    const json = await browser.fetch(`${fixture.origin}/data.json`);
    expect(json?.contentType).toBe("application/json");
    expect(TEXT.decode(json?.body)).toBe('{"ok":true}');
    expect(browser.stats().fellBack).toBe(before);

    const download = await browser.fetch(`${fixture.origin}/download.bin`);
    expect(TEXT.decode(download?.body)).toBe("binary trails");
    expect(browser.stats().fellBack).toBe(before + 1);
  });

  it("reports a missing page by its status", async () => {
    const missing = await browser.fetch(`${fixture.origin}/nope`);
    expect(missing?.status).toBe(404);
  });

  it("refuses a private address before it opens a page", async () => {
    const strict = await openBrowserFetch({
      noSandbox: Boolean(process.env.CI),
      guard: { env: {} },
      fallback: publicFetch({ env: {} })
    });
    try {
      await expect(strict.fetch(fixture.origin)).rejects.toThrow(/not a public address/);
      await expect(strict.fetch("file:///etc/passwd")).rejects.toThrow(/not a public address/);
      expect(fixture.requests).not.toContain("/etc/passwd");
    } finally {
      await strict.close();
    }
  });

  it("blocks the requests a page makes to private addresses, and its redirects", async () => {
    const guarded = await openBrowserFetch({
      idleTimeoutMs: 3_000,
      noSandbox: Boolean(process.env.CI),
      guard: {
        resolve: GUARD_RESOLVE,
        env: {},
        connect: (address, port) =>
          connect({
            host: "127.0.0.1",
            port: address.address === "203.0.113.10" ? fixture.port : port
          })
      },
      fallback: async () => null
    });
    try {
      const page = await guarded.fetch(`http://public.test:${fixture.port}/guard`);
      const html = TEXT.decode(page?.body);
      expect(html).toContain('data-own="loaded"');
      expect(html).toContain('data-internal="blocked"');
      expect(html).not.toContain('data-internal="loaded"');
      expect(page?.rendering).toEqual({ rendered: true, requests: [] });
      const refusedAfterScript = guarded.stats().refused;
      expect(refusedAfterScript).toBeGreaterThanOrEqual(1);

      const redirected = await guarded.fetch(
        `http://public.test:${fixture.port}/redirect-internal`
      );
      expect(redirected?.status).not.toBe(200);
      expect(guarded.stats().refused).toBeGreaterThan(refusedAfterScript);
    } finally {
      await guarded.close();
    }
  });

  it("renders on after it replaces a context", async () => {
    const short = await openBrowserFetch({ ...options, recycleAfterPages: 2 });
    try {
      for (const name of ["one", "two", "one", "two", "one"]) {
        const result = await short.fetch(`${fixture.origin}/p/${name}`);
        expect(TEXT.decode(result?.body)).toContain(`Client rendered detail ${name}`);
      }
      expect(short.stats()).toMatchObject({ rendered: 5, fellBack: 0, recycled: 2 });
    } finally {
      await short.close();
    }
  });

  it("says how to turn rendering off when Chromium cannot start", async () => {
    await expect(
      openBrowserFetch({ ...options, executablePath: "/nonexistent/chromium" })
    ).rejects.toThrow(/IMPORT_RENDER=http/);
  });
});

describe("resolveRenderIdleTimeout", () => {
  it("defaults to 10 seconds and never waits longer than a minute", () => {
    expect(resolveRenderIdleTimeout(undefined)).toBe(10_000);
    expect(resolveRenderIdleTimeout(Number.NaN)).toBe(10_000);
    expect(resolveRenderIdleTimeout(2_500)).toBe(2_500);
    expect(resolveRenderIdleTimeout(60_000)).toBe(60_000);
    expect(resolveRenderIdleTimeout(600_000)).toBe(60_000);
    expect(resolveRenderIdleTimeout(0)).toBe(1);
    expect(resolveRenderIdleTimeout(-5)).toBe(1);
  });
});
