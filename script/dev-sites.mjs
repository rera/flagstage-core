#!/usr/bin/env node
// Dev-only static server for published sites. Reads hostmap.json and serves
// that prefix. A published site maps to live/<siteId>/. AWS serves the same prefix
// from S3 through CloudFront.
// The app does not serve live HTML.

import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { edgeAction, edgeHeaders, originRoute } from "./dev-sites-edge.mjs";
import { proxyToOrigin } from "./dev-sites-proxy.mjs";

const root = resolve(process.env.FS_STORAGE_DIR ?? ".data/storage");
const port = Number(process.env.DEV_SITES_PORT ?? 8088);
const mapPath = join(root, "hostmap.json");

const types = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff2: "font/woff2",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8"
};

function keyFor(prefix, rawUri) {
  const normalized = prefix.endsWith("/") ? prefix : `${prefix}/`;
  let uri = rawUri;
  try {
    uri = decodeURIComponent(uri);
  } catch {
    return null;
  }
  if (uri.includes("\\")) return null;
  if (uri.split("/").some((part) => part === "." || part === "..")) return null;
  if (uri === "/" || uri === "") return `${normalized}index.html`;
  if (uri.startsWith("/")) uri = uri.slice(1);
  if (uri.endsWith("/")) return `${normalized}${uri}index.html`;
  const last = uri.slice(uri.lastIndexOf("/") + 1);
  if (!last.includes(".")) return `${normalized}${uri}/index.html`;
  return `${normalized}${uri}`;
}

function contentType(key) {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return types[ext] ?? "application/octet-stream";
}

function edgeRules(prefix) {
  const normalized = prefix.endsWith("/") ? prefix : `${prefix}/`;
  try {
    const parsed = JSON.parse(
      readFileSync(resolve(root, `${normalized}_flagstage/edge.json`), "utf8")
    );
    return parsed.version === 1 && Array.isArray(parsed.rules) ? parsed.rules : [];
  } catch {
    return [];
  }
}

const server = createServer((request, response) => {
  let map = {};
  try {
    map = JSON.parse(readFileSync(mapPath, "utf8"));
  } catch {
    map = {};
  }
  const host = String(request.headers.host ?? "")
    .split(":")[0]
    .toLowerCase();
  const prefix = map[host];
  if (!prefix) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("No published site for this host.");
    return;
  }
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  let pathname = url.pathname;
  const rules = edgeRules(prefix);
  const route = originRoute(rules, pathname);
  if (route) {
    proxyToOrigin(request, response, route.origin);
    return;
  }
  const extra = edgeHeaders(rules, host);
  const send = (status, headers, body) => {
    response.writeHead(status, { ...headers, ...extra });
    response.end(body);
  };
  const fail = (status, page) => {
    const normalized = prefix.endsWith("/") ? prefix : `${prefix}/`;
    const file = resolve(root, `${normalized}${page}`);
    if (file.startsWith(`${root}/`) && existsSync(file)) {
      send(status, { "content-type": contentType(page) }, readFileSync(file));
      return;
    }
    send(
      status,
      { "content-type": "text/plain; charset=utf-8" },
      status === 410 ? "Gone" : "Not found"
    );
  };
  const action = edgeAction(rules, pathname, url.searchParams);
  if (action?.gone) {
    fail(410, "410.html");
    return;
  }
  if (action?.redirect) {
    send(action.status, { location: action.redirect });
    return;
  }
  if (action?.rewrite) pathname = action.rewrite;
  const key = keyFor(prefix, pathname);
  if (!key) {
    fail(404, "404.html");
    return;
  }
  const file = resolve(root, key);
  if (file !== root && !file.startsWith(`${root}/`)) {
    fail(404, "404.html");
    return;
  }
  if (!existsSync(file)) {
    fail(404, "404.html");
    return;
  }
  send(200, { "content-type": contentType(key) }, readFileSync(file));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`published sites on http://127.0.0.1:${port} from ${root}`);
  console.log("open http://<slug>.localhost:" + port + " after adding that name in /etc/hosts");
});
