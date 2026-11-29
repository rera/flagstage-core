import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { registerPlugin, unregisterPlugin } from "./registry";
import { PluginRouteError, matchRoute, routeUrl, runPluginRoute, validateRoutes } from "./routes";
import { staticSecrets } from "./secrets";
import type { Plugin, PluginRoute } from "./types";

let plugin: Plugin;

beforeEach(() => {
  plugin = registerPlugin({
    id: "scores",
    label: "Scores",
    settings: z.object({ event: z.string().default("open") }),
    secrets: { api_key: { description: "Partner key" } }
  });
});
afterEach(() => unregisterPlugin("scores"));

const proxy: PluginRoute = {
  kind: "proxy",
  id: "board",
  path: "boards/:event",
  upstream: "https://api.partner.example/v1/boards/{event}",
  query: ["round"],
  headers: { Origin: "https://www.example.com", "x-api-key": { secret: "api_key" } },
  cacheSeconds: 30
};

const site = { siteId: "site-1", appOrigin: "https://app.example.com" };

function run(overrides: Partial<Parameters<typeof runPluginRoute>[0]> & { request: Request }) {
  return runPluginRoute({
    plugin,
    settings: {},
    site,
    routes: [proxy],
    path: "boards/open",
    secrets: staticSecrets({ scores: { api_key: "k-123" } }),
    ...overrides
  });
}

describe("routeUrl", () => {
  it("builds a URL on the app origin from the site and plugin ids", () => {
    expect(routeUrl(site, "scores", "boards/open", { round: "2" })).toBe(
      "https://app.example.com/p/site-1/scores/boards/open?round=2"
    );
    expect(() => routeUrl({}, "scores", "x")).toThrow(PluginRouteError);
  });
});

describe("matchRoute", () => {
  const routes: PluginRoute[] = [
    proxy,
    {
      kind: "handler",
      id: "post",
      path: "vote",
      methods: ["POST"],
      handle: () => new Response("ok")
    }
  ];

  it("matches by segments and decodes parameters", () => {
    const hit = matchRoute(routes, "GET", "boards/a%20b");
    expect(hit).not.toBe("method");
    expect(hit && hit !== "method" ? hit.params : null).toEqual({ event: "a b" });
  });

  it("tells a wrong method from no route", () => {
    expect(matchRoute(routes, "GET", "vote")).toBe("method");
    expect(matchRoute(routes, "GET", "nope")).toBeNull();
    expect(matchRoute(routes, "GET", "boards")).toBeNull();
    expect(matchRoute(routes, "GET", "boards/%E0%A4%A")).toBeNull();
  });
});

describe("validateRoutes", () => {
  const check = (route: PluginRoute) => validateRoutes(plugin, [route]);

  it("accepts the sample proxy", () => expect(() => check(proxy)).not.toThrow());

  it("rejects an upstream that is not https, has credentials, or depends on the request for its host", () => {
    expect(() =>
      check({ ...proxy, upstream: "http://api.partner.example/x" } as PluginRoute)
    ).toThrow(/https/);
    expect(() =>
      check({ ...proxy, upstream: "https://u:p@api.partner.example/x" } as PluginRoute)
    ).toThrow(/credentials/);
    expect(() =>
      check({ ...proxy, upstream: "https://{event}.partner.example/x" } as PluginRoute)
    ).toThrow(/host/);
    expect(() => check({ ...proxy, upstream: "not a url" } as PluginRoute)).toThrow(/not a URL/);
    expect(() =>
      check({ ...proxy, upstream: "http://localhost:9/x" } as PluginRoute)
    ).not.toThrow();
  });

  it("rejects an upstream parameter the path does not have and an undeclared secret", () => {
    expect(() => check({ ...proxy, upstream: "https://a.example/{other}" } as PluginRoute)).toThrow(
      /\{other\}/
    );
    expect(() => check({ ...proxy, headers: { k: { secret: "missing" } } } as PluginRoute)).toThrow(
      /did not declare/
    );
  });

  it("rejects duplicate ids, bad ids, and unsafe paths", () => {
    expect(() => validateRoutes(plugin, [proxy, proxy])).toThrow(/duplicate/);
    expect(() => check({ ...proxy, id: "Bad" } as PluginRoute)).toThrow(/bad id/);
    expect(() => check({ ...proxy, path: "a/../b" } as PluginRoute)).toThrow(/safe segments/);
  });
});

describe("runPluginRoute: proxy", () => {
  it("calls the fixed upstream with the server's headers, forwards only listed query parameters, and caches", async () => {
    const upstream = vi.fn(
      async (_url: URL | string, _init?: RequestInit) =>
        new Response('{"rows":[]}', {
          status: 200,
          headers: { "content-type": "application/json", "set-cookie": "a=b" }
        })
    );
    const response = await run({
      request: new Request("https://app.example.com/p/site-1/scores/boards/open?round=2&evil=1", {
        headers: { cookie: "session=1", origin: "https://evil.example" }
      }),
      fetch: upstream as unknown as typeof fetch
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=30");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe('{"rows":[]}');
    const call = upstream.mock.calls[0];
    expect(String(call?.[0])).toBe("https://api.partner.example/v1/boards/open?round=2");
    const headers = new Headers(call?.[1]?.headers);
    expect(headers.get("origin")).toBe("https://www.example.com");
    expect(headers.get("x-api-key")).toBe("k-123");
    expect(headers.get("cookie")).toBeNull();
    expect(call?.[1]?.redirect).toBe("error");
  });

  it("encodes path parameters so they cannot change the upstream path or host", async () => {
    const upstream = vi.fn(async () => new Response("{}"));
    await run({
      request: new Request("https://app.example.com/x"),
      path: "boards/..%2F..%2Fadmin%3Fa%3D1%23",
      fetch: upstream as unknown as typeof fetch
    });
    const url = String((upstream.mock.calls[0] as unknown[])[0]);
    expect(url.startsWith("https://api.partner.example/v1/boards/")).toBe(true);
    expect(new URL(url).hostname).toBe("api.partner.example");
    expect(url).toContain("..%2F..%2Fadmin%3Fa%3D1%23");
  });

  it("answers 503 when a required secret is not set for this site, and never calls upstream", async () => {
    const upstream = vi.fn(async () => new Response("{}"));
    const response = await run({
      request: new Request("https://app.example.com/x"),
      secrets: staticSecrets({}),
      fetch: upstream as unknown as typeof fetch
    });
    expect(response.status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("looks the secret up for this site only", async () => {
    const seen: string[] = [];
    await run({
      request: new Request("https://app.example.com/x"),
      secrets: (siteId, pluginId, name) => {
        seen.push(`${siteId}/${pluginId}/${name}`);
        return "v";
      },
      fetch: (async () => new Response("{}")) as unknown as typeof fetch
    });
    expect(seen).toEqual(["site-1/scores/api_key"]);
  });

  it("does not cache an error and answers 502 when the upstream fails or is too large", async () => {
    const failing = await run({
      request: new Request("https://app.example.com/x"),
      fetch: (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch
    });
    expect(failing.status).toBe(502);
    const upstreamError = await run({
      request: new Request("https://app.example.com/x"),
      fetch: (async () => new Response("no", { status: 500 })) as unknown as typeof fetch
    });
    expect(upstreamError.status).toBe(500);
    expect(upstreamError.headers.get("cache-control")).toBe("no-store");
    const big = await run({
      request: new Request("https://app.example.com/x"),
      fetch: (async () => new Response("x".repeat(1_000_001))) as unknown as typeof fetch
    });
    expect(big.status).toBe(502);
  });

  it("returns 404 for no route and 405 for the wrong method", async () => {
    expect((await run({ request: new Request("https://a.example/x"), path: "nope" })).status).toBe(
      404
    );
    expect(
      (await run({ request: new Request("https://a.example/x", { method: "POST", body: "{}" }) }))
        .status
    ).toBe(405);
  });
});

describe("runPluginRoute: handler", () => {
  it("passes params, settings, the site, and a secret reader that only knows declared names", async () => {
    const seen: unknown[] = [];
    const response = await run({
      routes: [
        {
          kind: "handler",
          id: "echo",
          path: "echo/:word",
          handle: async (_request, params, ctx) => {
            seen.push(
              params,
              ctx.settings,
              ctx.site,
              await ctx.secret("api_key"),
              await ctx.secret("other")
            );
            return new Response("done", { status: 201 });
          }
        }
      ],
      settings: { event: "pga" },
      path: "echo/hi",
      request: new Request("https://a.example/x")
    });
    expect(response.status).toBe(201);
    expect(seen).toEqual([{ word: "hi" }, { event: "pga" }, site, "k-123", undefined]);
  });
});
