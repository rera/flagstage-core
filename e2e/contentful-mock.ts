import { createServer } from "node:http";

import {
  buildSpace,
  createPublicSite,
  MockContentful
} from "../packages/importer/src/contentful/fixtures";

/**
 * The Contentful API and the published site for the Contentful import test.
 * Both are in-memory fixtures. Nothing here reaches Contentful or the internet.
 *
 *   API and asset files   http://127.0.0.1:$E2E_CONTENTFUL_PORT
 *   Published site        http://127.0.0.1:$E2E_CONTENTFUL_SITE_PORT
 */

const apiPort = Number(process.env.E2E_CONTENTFUL_PORT ?? "4002");
const sitePort = Number(process.env.E2E_CONTENTFUL_SITE_PORT ?? "4003");
const token = process.env.E2E_CONTENTFUL_TOKEN ?? "e2e-contentful-token";

const space = buildSpace({ stories: 12, assetBase: `http://127.0.0.1:${apiPort}/files` });
const mock = new MockContentful(space, { token });
const site = createPublicSite(space, { origin: `http://127.0.0.1:${sitePort}` });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${apiPort}`);
  if (url.pathname === "/health") {
    response.end("ok");
    return;
  }
  if (url.pathname.startsWith("/files/")) {
    response.writeHead(200, {
      "content-type": url.pathname.endsWith(".pdf") ? "application/pdf" : "image/png"
    });
    response.end(PNG);
    return;
  }
  const answer = await mock.fetch(url.toString(), {
    method: "GET",
    headers: { authorization: request.headers.authorization ?? "" }
  });
  response.writeHead(answer.status, {
    "content-type": "application/json",
    ...(answer.headers.get("x-contentful-ratelimit-reset")
      ? { "x-contentful-ratelimit-reset": answer.headers.get("x-contentful-ratelimit-reset") ?? "" }
      : {})
  });
  response.end(await answer.text());
}).listen(apiPort, "127.0.0.1");

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${sitePort}`);
  const answer = await site.fetchPage(`http://127.0.0.1:${sitePort}${url.pathname}`);
  response.writeHead(answer?.status ?? 404, {
    "content-type": answer?.contentType ?? "text/plain"
  });
  response.end(Buffer.from(answer?.body ?? new Uint8Array()));
}).listen(sitePort, "127.0.0.1");
