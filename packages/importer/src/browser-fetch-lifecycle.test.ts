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
};

type FakePage = {
  on(event: string, handler: Handler): void;
  mainFrame(): object;
  goto(url: string): Promise<unknown>;
  waitForLoadState(): Promise<void>;
  content(): Promise<string>;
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
  fail: new Set<string>(),
  requests: [] as FakeRequest[],
  gate: undefined as undefined | Promise<void>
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
          if (script.fail.has(new URL(url).pathname)) throw new Error("net::ERR_FAILED\nlog");
          await script.gate;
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
              url: () => (item.url.startsWith("/") ? own + item.url : item.url),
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
        content: async () => "<html><body>rendered</body></html>",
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
  script.fail.clear();
  script.requests = [];
  script.gate = undefined;
});

describe("browser context lifetime", () => {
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
