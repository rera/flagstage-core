import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { originRoute } from "../../../script/dev-sites-edge.mjs";
import { proxyToOrigin } from "../../../script/dev-sites-proxy.mjs";
import { resolveOrigin } from "./edge";
import type { EdgeRule } from "./types";

const servers: Server[] = [];

async function listen(handler: Parameters<typeof createServer>[1]): Promise<Server> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

const originOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        })
    )
  );
});

function get(
  server: Server,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; headers: IncomingMessage["headers"]; raw: string[]; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      `${originOf(server)}${options.path}`,
      { method: options.method ?? "GET", headers: options.headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            raw: response.rawHeaders,
            body: Buffer.concat(chunks).toString()
          })
        );
      }
    );
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

describe("dev sites origin proxy", () => {
  it("returns the origin's status, headers, and body unchanged", async () => {
    const seen: Array<{ url?: string; method?: string; host?: string; cookie?: string }> = [];
    const origin = await listen((req, res) => {
      seen.push({
        url: req.url,
        method: req.method,
        host: req.headers.host,
        cookie: req.headers.cookie
      });
      res.writeHead(418, "I am a teapot", [
        ["content-type", "application/json"],
        ["set-cookie", "a=1; Path=/"],
        ["set-cookie", "b=2; Path=/"],
        ["x-origin", "app"],
        ["cache-control", "private, no-store"]
      ]);
      res.end('{"teapot":true}');
    });
    const sites = await listen((req, res) => proxyToOrigin(req, res, originOf(origin)));
    const answer = await get(sites, {
      path: "/app/dashboard?tab=2",
      headers: { cookie: "session=abc" }
    });
    expect(answer.status).toBe(418);
    expect(answer.body).toBe('{"teapot":true}');
    expect(answer.headers["content-type"]).toBe("application/json");
    expect(answer.headers["x-origin"]).toBe("app");
    expect(answer.headers["cache-control"]).toBe("private, no-store");
    expect(answer.headers["set-cookie"]).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(seen).toEqual([
      {
        url: "/app/dashboard?tab=2",
        method: "GET",
        host: new URL(originOf(origin)).host,
        cookie: "session=abc"
      }
    ]);
  });

  it("passes a request body and a redirect through without following it", async () => {
    const origin = await listen((req, res) => {
      if (req.url === "/app/go") {
        res.writeHead(302, { location: "/app/next" });
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        res.writeHead(201, { "content-type": "text/plain" });
        res.end(`${req.method}:${Buffer.concat(chunks).toString()}`);
      });
    });
    const sites = await listen((req, res) => proxyToOrigin(req, res, originOf(origin)));
    const posted = await get(sites, { method: "POST", path: "/app/save", body: "hello" });
    expect(posted.status).toBe(201);
    expect(posted.body).toBe("POST:hello");
    const redirected = await get(sites, { path: "/app/go" });
    expect(redirected.status).toBe(302);
    expect(redirected.headers.location).toBe("/app/next");
  });

  it("answers 502 when the origin is not there", async () => {
    const closed = await listen((_req, res) => res.end());
    const origin = originOf(closed);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const sites = await listen((req, res) => proxyToOrigin(req, res, origin));
    const answer = await get(sites, { path: "/app/x" });
    expect(answer.status).toBe(502);
  });
});

describe("dev sites origin route matching", () => {
  it("agrees with the plugin's resolver", () => {
    const rules: EdgeRule[] = [
      { kind: "origin", path: "/app/admin", origin: "https://admin.example.com" },
      { kind: "origin", path: "/app/*", origin: "https://app.example.com" },
      { kind: "rewrite", from: "/shop", to: "/store.html" }
    ];
    for (const path of ["/app/admin", "/app/admin/x", "/app/", "/app", "/apple", "/shop", "/"]) {
      expect(originRoute(rules, path)).toEqual(resolveOrigin(rules, path));
    }
  });
});
