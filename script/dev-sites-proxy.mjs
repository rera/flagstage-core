import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

/**
 * Pass a request to an origin and send the answer back as it came: status,
 * headers, and body, with no decoding. The origin sees its own host name, as it
 * does behind CloudFront. Mirrors the origin routes of the deployed stack, so a
 * route can be tried with no AWS.
 */
export function proxyToOrigin(incoming, outgoing, origin) {
  const target = new URL(incoming.url ?? "/", origin);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  const headers = {};
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (!HOP_BY_HOP.has(name) && name !== "host") headers[name] = value;
  }
  headers.host = target.host;
  const upstream = send(target, { method: incoming.method, headers }, (response) => {
    const raw = [];
    for (let index = 0; index < response.rawHeaders.length; index += 2) {
      const name = response.rawHeaders[index];
      if (!HOP_BY_HOP.has(name.toLowerCase())) raw.push(name, response.rawHeaders[index + 1]);
    }
    outgoing.writeHead(response.statusCode ?? 502, response.statusMessage, raw);
    response.pipe(outgoing);
  });
  upstream.on("error", () => {
    if (outgoing.headersSent) {
      outgoing.destroy();
      return;
    }
    outgoing.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    outgoing.end("The origin did not answer.");
  });
  incoming.pipe(upstream);
}
