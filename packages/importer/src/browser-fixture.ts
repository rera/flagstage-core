import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small site for browser-rendering tests. `/` is an empty shell: a script
 * fetches `/api/items` and writes the links, the heading, and an image into
 * the page, so none of it is in the HTML the server sends.
 */
export type RenderFixture = {
  origin: string;
  port: number;
  /** User-Agent of every request that asked for an HTML page. */
  pageAgents: string[];
  /** Paths the server was asked for, in order. */
  requests: string[];
  /** The most `/slow/*` requests in flight at once. */
  peakSlow(): number;
  close(): Promise<void>;
};

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

const SHELL = `<!doctype html><html lang="en"><head><title>Acme Trails</title></head><body>
<div id="app">Loading</div>
<script src="/app.js"></script>
</body></html>`;

const APP = `
fetch("/api/items")
  .then((response) => response.json())
  .then((items) => {
    const app = document.getElementById("app");
    app.innerHTML =
      "<h1>Client rendered trails</h1>" +
      items.map((item) => '<a href="/p/' + item + '">Trail ' + item + "</a>").join(" ") +
      '<img src="/img/hero.png" alt="Hero">';
  });
`;

function detail(slug: string): string {
  return `<!doctype html><html><head><title>Trail ${slug}</title></head><body>
<main id="m"></main>
<script>document.getElementById("m").textContent = "Client rendered detail ${slug}";</script>
</body></html>`;
}

export async function startRenderFixture(): Promise<RenderFixture> {
  const requests: string[] = [];
  const pageAgents: string[] = [];
  let slowNow = 0;
  let slowPeak = 0;
  const send = (response: ServerResponse, type: string, body: string | Buffer, status = 200) => {
    response.writeHead(status, { "content-type": type });
    response.end(body);
  };
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://fixture.invalid");
    requests.push(url.pathname);
    const html = (body: string) => {
      pageAgents.push(String(request.headers["user-agent"] ?? ""));
      send(response, "text/html; charset=utf-8", body);
    };
    if (url.pathname === "/") return html(SHELL);
    if (url.pathname === "/app.js") return send(response, "text/javascript", APP);
    if (url.pathname === "/api/items") {
      return void setTimeout(() => send(response, "application/json", '["one","two"]'), 300);
    }
    if (url.pathname === "/p/one" || url.pathname === "/p/two") {
      return html(detail(url.pathname.slice(3)));
    }
    if (url.pathname === "/img/hero.png") return send(response, "image/png", PNG);
    if (url.pathname === "/robots.txt") {
      return send(response, "text/plain", "User-agent: *\nDisallow: /private\n");
    }
    if (url.pathname === "/private") return html("<p>private</p>");
    if (url.pathname === "/data.json") return send(response, "application/json", '{"ok":true}');
    if (url.pathname === "/download.bin") {
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="trails.bin"'
      });
      return void response.end("binary trails");
    }
    if (url.pathname.startsWith("/slow/")) {
      slowNow += 1;
      slowPeak = Math.max(slowPeak, slowNow);
      return void setTimeout(() => {
        slowNow -= 1;
        html(`<!doctype html><title>slow</title><p>${url.pathname}</p>`);
      }, 400);
    }
    if (url.pathname === "/busy") {
      return html(`<!doctype html><title>busy</title><div id="x">Rendered while busy</div>
<script>setInterval(() => fetch("/ping?" + Date.now()), 50);</script>`);
    }
    if (url.pathname === "/ping") return send(response, "text/plain", "pong");
    if (url.pathname === "/spin") {
      return html(`<!doctype html><title>spin</title><p>Spins after load</p>
<script>setTimeout(() => { for (;;) {} }, 50);</script>`);
    }
    if (url.pathname === "/redirect-internal") {
      response.writeHead(302, { location: "http://internal.test/secret" });
      return void response.end();
    }
    if (url.pathname === "/guard") {
      return html(`<!doctype html><title>guard</title>
<script src="/ok.js" onload="document.documentElement.dataset.own='loaded'"></script>
<script src="http://internal.test/x.js"
  onload="document.documentElement.dataset.internal='loaded'"
  onerror="document.documentElement.dataset.internal='blocked'"></script>
<p id="guard-done">done</p>`);
    }
    if (url.pathname === "/ok.js") return send(response, "text/javascript", "");
    send(response, "text/plain", "missing", 404);
  };
  const server: Server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    pageAgents,
    requests,
    peakSlow: () => slowPeak,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}
