import { beforeEach, describe, expect, it, vi } from "vitest";

import { openBrowserFetch, type BrowserFetch } from "./browser-fetch";
import type { Fetched } from "./types";

type Handler = (event: unknown) => void;

type FakeRequest = {
  url: string;
  type: string;
  method?: string;
  navigation?: boolean;
  contentType?: string;
  /** The request throws when read, as one for a page that has already closed can. */
  broken?: boolean;
};

type FakePage = {
  on(event: string, handler: Handler): void;
  mainFrame(): object;
  goto(url: string): Promise<unknown>;
  waitForLoadState(): Promise<void>;
  evaluate(read: (budget: number) => string | null, budget: number): Promise<string | null>;
  close(): Promise<void>;
};

const world = vi.hoisted(() => ({
  launch: undefined as undefined | (() => Promise<unknown>)
}));

vi.mock("playwright-core", () => ({
  chromium: { launch: () => world.launch?.() }
}));

const PLAIN_HTML = "<html><body>plain</body></html>";

/** What the fake pages do, set by each test. */
const script = {
  binaryBody: vi.fn(),
  transferred: vi.fn(),
  html: "",
  fail: new Set<string>(),
  requests: [] as FakeRequest[],
  gate: undefined as undefined | Promise<void>,
  /** Holds a page that is going to fail until the test lets it. */
  failGate: undefined as undefined | Promise<void>
};

function fakeContext() {
  const context = {
    closed: 0,
    on: vi.fn(),
    close: vi.fn(async () => {
      context.closed += 1;
    }),
    newPage: vi.fn(async (): Promise<FakePage> => {
      const handlers = new Map<string, Handler[]>();
      const frame = {};
      const emit = (event: string, payload: unknown) =>
        handlers.get(event)?.forEach((handler) => handler(payload));
      return {
        on: (event, handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
        mainFrame: () => frame,
        async goto(url: string) {
          await script.gate;
          if (script.fail.has(new URL(url).pathname)) {
            await script.failGate;
            throw new Error("net::ERR_FAILED\nlog");
          }
          if (new URL(url).pathname === "/binary")
            return {
              status: () => 200,
              headers: () => ({ "content-type": "application/octet-stream" }),
              body: script.binaryBody
            };
          const own = new URL(url).origin;
          const navigation = {
            url: () => url,
            method: () => "GET",
            resourceType: () => "document",
            isNavigationRequest: () => true,
            frame: () => frame
          };
          emit("request", navigation);
          for (const item of script.requests) {
            const request = {
              url: () => {
                if (item.broken) throw new Error("The page is closed.");
                return item.url.startsWith("/") ? own + item.url : item.url;
              },
              method: () => item.method ?? "GET",
              resourceType: () => item.type,
              isNavigationRequest: () => item.navigation ?? false,
              frame: () => frame
            };
            emit("request", request);
            emit("response", {
              request: () => request,
              headers: () => ({ "content-type": item.contentType ?? "text/plain" })
            });
          }
          return {
            status: () => 200,
            headers: () => ({ "content-type": "text/html" })
          };
        },
        waitForLoadState: async () => undefined,
        async evaluate(read, budget) {
          vi.stubGlobal("document", { documentElement: { outerHTML: script.html } });
          try {
            const result = read(budget);
            script.transferred(result);
            return result;
          } finally {
            vi.unstubAllGlobals();
          }
        },
        close: async () => undefined
      };
    })
  };
  return context;
}

type FakeContext = ReturnType<typeof fakeContext>;

function fakeBrowser() {
  const contexts: FakeContext[] = [];
  const handlers = new Map<string, () => void>();
  const browser = {
    contexts,
    on: (event: string, handler: () => void) => void handlers.set(event, handler),
    newContext: vi.fn(async () => {
      const context = fakeContext();
      contexts.push(context);
      return context;
    }),
    close: vi.fn(async () => undefined),
    crash: () => handlers.get("disconnected")?.()
  };
  return browser;
}

const plain: Fetched = {
  status: 200,
  body: new TextEncoder().encode(PLAIN_HTML),
  contentType: "text/html"
};

async function open(extra: Parameters<typeof openBrowserFetch>[0] = {}): Promise<BrowserFetch> {
  return openBrowserFetch({
    guard: { resolve: async () => [{ address: "203.0.113.10", family: 4 }], env: {} },
    fallback: async () => plain,
    ...extra
  });
}

const page = (name: string) => `http://shop.example.com/${name}`;

beforeEach(() => {
  script.html = "<html><body>rendered</body></html>";
  script.transferred.mockClear();
  script.fail.clear();
  script.requests = [];
  script.gate = undefined;
  script.failGate = undefined;
});

describe("browser context lifetime", () => {
  it("rejects oversized HTML in Chromium before transferring it, including multibyte text", async () => {
    world.launch = async () => fakeBrowser();
    const fetcher = await open({ maxBytes: 32 });
    try {
      script.html = "x".repeat(1024);
      expect(await fetcher.fetch(page("large"))).toBeNull();
      script.html = "<p>é</p>";
      expect(await fetcher.fetch(page("unicode"), { maxBytes: () => 8 })).toBeNull();
      expect(script.transferred.mock.calls).toEqual([[null], [null]]);
      const exact = await fetcher.fetch(page("exact"), { maxBytes: () => 9 });
      expect(exact?.body.byteLength).toBe(9);
    } finally {
      await fetcher.close();
    }
  });

  it("bounds extensionless downloads without reading the browser response body", async () => {
    world.launch = async () => fakeBrowser();
    const fetcher = await open({
      maxBytes: 1024,
      fallback: async (_, request) => {
        expect(request?.maxBytes?.("application/octet-stream")).toBe(1024);
        return plain;
      }
    });
    try {
      expect(await fetcher.fetch(page("binary"))).toBe(plain);
      expect(script.binaryBody).not.toHaveBeenCalled();
    } finally {
      await fetcher.close();
    }
  });
  it("replaces the context after its page limit, and closes the old one", async () => {
    const browser = fakeBrowser();
    world.launch = async () => browser;
    const fetcher = await open({ recycleAfterPages: 2 });
    try {
      for (const name of ["a", "b", "c", "d", "e"]) await fetcher.fetch(page(name));
      expect(browser.newContext).toHaveBeenCalledTimes(3);
      expect(browser.contexts.map((context) => context.closed)).toEqual([1, 1, 0]);
      expect(fetcher.stats()).toMatchObject({ rendered: 5, fellBack: 0, recycled: 2 });
    } finally {
      await fetcher.close();
    }
  });

  it("replaces the context after a page fails, and keeps the failed page's result honest", async () => {
    const browser = fakeBrowser();
    world.launch = async () => browser;
    const fetcher = await open();
    try {
      script.fail.add("/broken");
      const failed = await fetcher.fetch(page("broken"));
      expect(failed?.rendering).toEqual({ rendered: false, reason: "net::ERR_FAILED" });
      expect(browser.contexts[0]?.closed).toBe(1);
      const next = await fetcher.fetch(page("fine"));
      expect(next?.rendering?.rendered).toBe(true);
      expect(browser.newContext).toHaveBeenCalledTimes(2);
      expect(fetcher.stats()).toMatchObject({ rendered: 1, fellBack: 1, recycled: 1 });
    } finally {
      await fetcher.close();
    }
  });

  it("lets pages still open in a retired context finish before closing it", async () => {
    const browser = fakeBrowser();
    world.launch = async () => browser;
    const fetcher = await open({ recycleAfterPages: 2, concurrency: 2 });
    try {
      let release: () => void = () => undefined;
      script.gate = new Promise<void>((resolve) => (release = resolve));
      const both = Promise.all([fetcher.fetch(page("a")), fetcher.fetch(page("b"))]);
      await vi.waitFor(() => expect(fetcher.stats().recycled).toBe(1));
      expect(browser.contexts[0]?.closed).toBe(0);
      release();
      await both;
      expect(browser.contexts[0]?.closed).toBe(1);
    } finally {
      await fetcher.close();
    }
  });
});

describe("browser context lifetime, failures on a retired context", () => {
  it("closes a retired context when the last page on it fails", async () => {
    const browser = fakeBrowser();
    world.launch = async () => browser;
    const fetcher = await open({ recycleAfterPages: 2, concurrency: 2 });
    try {
      let release: () => void = () => undefined;
      let failNow: () => void = () => undefined;
      script.gate = new Promise<void>((resolve) => (release = resolve));
      script.failGate = new Promise<void>((resolve) => (failNow = resolve));
      script.fail.add("/b");
      const first = fetcher.fetch(page("a"));
      const last = fetcher.fetch(page("b"));
      await vi.waitFor(() => expect(fetcher.stats().recycled).toBe(1));
      release();
      expect((await first)?.rendering?.rendered).toBe(true);
      expect(browser.contexts[0]?.closed).toBe(0);
      failNow();
      expect((await last)?.rendering?.rendered).toBe(false);
      expect(browser.contexts[0]?.closed).toBe(1);
      expect(fetcher.stats().recycled).toBe(1);
    } finally {
      await fetcher.close();
    }
  });

  it("closes a context once each of several failing pages has left it", async () => {
    const browser = fakeBrowser();
    world.launch = async () => browser;
    const fetcher = await open({ concurrency: 3 });
    try {
      for (const name of ["x", "y", "z"]) script.fail.add(`/${name}`);
      await Promise.all(["x", "y", "z"].map((name) => fetcher.fetch(page(name))));
      expect(browser.contexts[0]?.closed).toBe(1);
      expect(fetcher.stats().recycled).toBe(1);
    } finally {
      await fetcher.close();
    }
  });
});

describe("falling back to unrendered pages", () => {
  it("says why a page was read without scripts, and keeps the plain page", async () => {
    const browser = fakeBrowser();
    world.launch = async () => browser;
    const fetcher = await open();
    try {
      script.fail.add("/broken");
      const result = await fetcher.fetch(page("broken"));
      expect(result?.body).toEqual(plain.body);
      expect(result?.rendering).toEqual({ rendered: false, reason: "net::ERR_FAILED" });
    } finally {
      await fetcher.close();
    }
  });

  it("reads every page without scripts once Chromium has failed to launch 3 times, and stops trying", async () => {
    const browser = fakeBrowser();
    let launches = 0;
    world.launch = async () => {
      launches += 1;
      if (launches === 1) return browser;
      throw new Error("no display");
    };
    const fetcher = await open();
    try {
      browser.crash();
      const reasons: string[] = [];
      for (const name of ["a", "b", "c", "d", "e"]) {
        const result = await fetcher.fetch(page(name));
        expect(result?.rendering?.rendered).toBe(false);
        if (result?.rendering && !result.rendering.rendered) reasons.push(result.rendering.reason);
      }
      expect(launches).toBe(4);
      expect(reasons[0]).toMatch(/no display/);
      expect(reasons[3]).toBe("Chromium failed to start 3 times.");
      expect(reasons[4]).toBe("Chromium failed to start 3 times.");
      expect(fetcher.stats().fellBack).toBe(5);
    } finally {
      await fetcher.close();
    }
  });
});

describe("runtime request recording", () => {
  async function record(requests: FakeRequest[], url = page("home")) {
    const browser = fakeBrowser();
    world.launch = async () => browser;
    script.requests = requests;
    const fetcher = await open();
    try {
      const result = await fetcher.fetch(url);
      return result?.rendering?.rendered ? result.rendering : undefined;
    } finally {
      await fetcher.close();
    }
  }

  it("lists same-origin fetch, XHR, JSON, and API-path requests once each, without queries", async () => {
    const rendering = await record([
      { url: "/api/items?token=secret", type: "fetch" },
      { url: "/api/items?token=other", type: "fetch" },
      { url: "/legacy/load", type: "xhr", method: "POST" },
      { url: "/data/feed", type: "other", contentType: "application/json; charset=utf-8" },
      { url: "/wp-json/wp/v2/posts", type: "other" },
      { url: "/app.js", type: "script" },
      { url: "/api/bundle.js", type: "script", contentType: "application/json" },
      { url: "/logo.png", type: "image" },
      { url: "/frame", type: "document" },
      { url: "https://cdn.example.net/api/items", type: "fetch" }
    ]);
    expect(rendering?.requests).toEqual([
      { method: "GET", path: "/api/items", via: "fetch" },
      { method: "POST", path: "/legacy/load", via: "xhr" },
      { method: "GET", path: "/data/feed", via: "json" },
      { method: "GET", path: "/wp-json/wp/v2/posts", via: "api-path" }
    ]);
  });

  it("drops path parameters, and cuts a very long path", async () => {
    const rendering = await record([
      { url: "/api/cart;jsessionid=ABC123?x=1", type: "fetch" },
      { url: "/api/cart;jsessionid=XYZ789", type: "fetch" },
      { url: `/api/${"a".repeat(5000)}`, type: "fetch" }
    ]);
    expect(rendering?.requests.map((item) => item.path)).toEqual([
      "/api/cart",
      `/api/${"a".repeat(507)}`
    ]);
  });

  it("does not fail the render when a request cannot be read", async () => {
    const rendering = await record([
      { url: "/api/broken", type: "fetch", broken: true },
      { url: "/api/ok", type: "fetch" }
    ]);
    expect(rendering?.requests).toEqual([{ method: "GET", path: "/api/ok", via: "fetch" }]);
  });

  it("treats the host a page redirected to as its own origin", async () => {
    const rendering = await record([
      { url: "http://www.shop.example.com/", type: "document", navigation: true },
      { url: "http://www.shop.example.com/api/me", type: "fetch" },
      { url: "http://shop.example.com/api/old", type: "fetch" }
    ]);
    expect(rendering?.requests).toEqual([{ method: "GET", path: "/api/me", via: "fetch" }]);
  });

  it("lists a limited number of requests and counts the rest", async () => {
    const rendering = await record(
      Array.from({ length: 53 }, (_, index) => ({ url: `/api/n/${index}`, type: "fetch" }))
    );
    expect(rendering?.requests).toHaveLength(50);
    expect(rendering?.rendered && rendering.requestsOmitted).toBe(3);
  });
});
