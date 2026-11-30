import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
  type Server
} from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import { publicAddresses, type PublicAddress } from "@flagstage/core";

export type GuardProxyOptions = {
  /** Host lookup. Defaults to the system resolver. */
  resolve?: (host: string) => Promise<PublicAddress[]>;
  /** Read for `FLAGSTAGE_ALLOW_PRIVATE_FETCH`. Defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /**
   * Opens the connection to a checked address. The default is a plain TCP
   * connection to that address and port. A test uses this to stand in for a
   * public address.
   */
  connect?: (address: PublicAddress, port: number) => Socket;
  /** Close a tunnel that has been silent this long. Default 120 seconds. */
  idleTimeoutMs?: number;
};

export type GuardProxy = {
  /** The address a browser takes as its proxy, such as `http://127.0.0.1:41233`. */
  url: string;
  /** Requests and tunnels refused because the host is not a public address. */
  refused(): number;
  close(): Promise<void>;
};

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const DEFAULT_IDLE_MS = 120_000;
const DEFAULT_CACHE_MS = 30_000;
const MAX_CACHED_HOSTS = 2_000;

/**
 * A forward proxy on the loopback interface that only reaches public hosts.
 *
 * A browser that renders a page makes requests the page chooses: scripts,
 * frames, redirects, and WebSocket connections. Pointing the browser at this
 * proxy applies the importer's public-address check to every one of them, and
 * the connection goes to the address that was checked, so a host that answers
 * a second lookup with a private address gets nothing. HTTPS passes through as
 * a tunnel, so the proxy sees the host and port and never the content.
 */
export async function startGuardProxy(options: GuardProxyOptions = {}): Promise<GuardProxy> {
  const idleMs = options.idleTimeoutMs ?? DEFAULT_IDLE_MS;
  const open = options.connect ?? ((address, port) => connect({ host: address.address, port }));
  const known = new Map<string, { at: number; addresses: PublicAddress[] }>();
  const sockets = new Set<Duplex>();
  let refusals = 0;

  const check = async (host: string): Promise<PublicAddress[]> => {
    const key = host.toLowerCase();
    const cached = known.get(key);
    const now = Date.now();
    if (cached && now - cached.at < DEFAULT_CACHE_MS) return cached.addresses;
    const addresses = await publicAddresses(host, {
      ...(options.resolve ? { resolve: options.resolve } : {}),
      ...(options.env ? { env: options.env } : {})
    });
    if (known.size >= MAX_CACHED_HOSTS) known.clear();
    known.set(key, { at: now, addresses });
    return addresses;
  };

  const track = (socket: Duplex) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    return socket;
  };

  const refuse = (response: ServerResponse) => {
    refusals += 1;
    response.writeHead(403, { "content-type": "text/plain", connection: "close" });
    response.end("Not a public address.");
  };

  const server: Server = createServer((incoming, outgoing) => {
    void (async () => {
      let target: URL;
      try {
        target = new URL(incoming.url ?? "");
      } catch {
        outgoing.writeHead(400).end();
        return;
      }
      if (target.protocol !== "http:") {
        outgoing.writeHead(400).end();
        return;
      }
      let addresses: PublicAddress[];
      try {
        addresses = await check(target.hostname);
      } catch {
        refuse(outgoing);
        return;
      }
      const address = addresses[0];
      if (!address) {
        refuse(outgoing);
        return;
      }
      const port = Number(target.port || 80);
      const upstream = httpRequest({
        method: incoming.method,
        path: `${target.pathname}${target.search}`,
        headers: forwardedHeaders(incoming),
        createConnection: () => track(open(address, port)) as Socket,
        timeout: idleMs
      });
      upstream.on("response", (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, forwardedHeaders(answer));
        answer.pipe(outgoing);
      });
      upstream.on("timeout", () => upstream.destroy());
      upstream.on("error", () => {
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end();
      });
      incoming.pipe(upstream);
    })();
  });

  server.on("connect", (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
    track(client);
    void (async () => {
      const separator = (incoming.url ?? "").lastIndexOf(":");
      const host = (incoming.url ?? "").slice(0, separator);
      const port = Number((incoming.url ?? "").slice(separator + 1));
      if (separator < 1 || !Number.isInteger(port) || port < 1 || port > 65_535) {
        client.end("HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n");
        return;
      }
      let addresses: PublicAddress[];
      try {
        addresses = await check(host);
      } catch {
        refusals += 1;
        client.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
        return;
      }
      const address = addresses[0];
      if (!address) {
        refusals += 1;
        client.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
        return;
      }
      const upstream = track(open(address, port)) as Socket;
      upstream.setTimeout(idleMs, () => upstream.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.once("error", () => {
        if (client.writable) client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n");
      });
      upstream.once("close", () => client.destroy());
      client.once("close", () => upstream.destroy());
    })();
  });
  server.on("clientError", (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    refused: () => refusals,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}

function forwardedHeaders(message: IncomingMessage): OutgoingHttpHeaders {
  const connection = String(message.headers.connection ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase());
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(message.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || connection.includes(name)) continue;
    headers[name] = value;
  }
  return headers;
}
