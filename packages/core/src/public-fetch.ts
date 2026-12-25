import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Readable, pipeline, type Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3]
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  // The IPv4-compatible range, `::a.b.c.d`, which holds `::` and `::1` as well.
  ["::", 96],
  ["::", 128],
  ["::1", 128],
  // Addresses that carry an IPv4 address to a translator or tunnel, which can
  // then reach an IPv4 host the check never looked at.
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8]
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv6");
}

/** Loopback, private, link-local (cloud metadata), shared, and multicast addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return PRIVATE.check(address, "ipv4");
  if (family === 6) return PRIVATE.check(address, "ipv6");
  return true;
}

type Resolve = (host: string) => Promise<Array<{ address: string; family: number }>>;

/**
 * Sends one request. `addresses` are the addresses the host was checked
 * against, or empty when the check is off. The default transport connects to
 * them and does not resolve the host again.
 */
type RawFetch = (
  url: string,
  init: RequestInit,
  addresses: readonly PublicAddress[]
) => Promise<Response>;

export type PublicFetchOptions = {
  fetch?: RawFetch;
  resolve?: Resolve;
  /** `FLAGSTAGE_ALLOW_PRIVATE_FETCH=1` turns the check off, for local development. Read from the process only. */
  env?: Record<string, string | undefined>;
  /** Sent as `user-agent`. */
  userAgent?: string;
  /** Sent as `accept`. Default any type. */
  accept?: string;
  /** Largest response body to read. Default 32 MB. */
  maxBytes?: number;
  /** Give up on each request, and on reading its body, after this long. Default none. */
  timeoutMs?: number;
};

/** What one call to a public fetch may narrow for itself. */
export type PublicRequest = {
  /** Select a streaming consumer from the headers. Return false to discard the response. Both options return an empty body. */
  stream?: (
    contentType: string,
    status: number
  ) => ((body: AsyncIterable<Uint8Array>) => Promise<void>) | undefined | false;
  /**
   * The most to read for a response with this content type. It is applied from
   * the headers, so a body over the limit is refused before any of it is read.
   * The fetch's own `maxBytes` still applies.
   */
  maxBytes?: (contentType: string) => number;
  /**
   * Keep the first bytes of a body over the limit instead of refusing it, for
   * a caller that reads only the start of a page.
   */
  truncate?: boolean;
  /** Stops the request, and the read of its body, when it aborts. */
  signal?: AbortSignal;
};

/** The error a public fetch throws for a body over its limit. `limit` is in bytes. */
export class PublicFetchTooLarge extends Error {
  constructor(readonly limit: number) {
    super(`The response is larger than the ${megabytes(limit)} public fetch limit.`);
    this.name = "PublicFetchTooLarge";
  }
}

/** What a public fetch returns. `url` is the address after redirects. */
export type PublicResponse = {
  status: number;
  body: Uint8Array;
  contentType: string;
  url: string;
};

const MAX_REDIRECTS = 10;
export const MAX_PUBLIC_FETCH_BYTES = 32 * 1024 * 1024;

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

// A cloned response shares its source. Cancellation closes our branch
// immediately, but its promise can wait indefinitely for the other reader.
function discard(body: ReadableStream | ReadableStreamDefaultReader<Uint8Array> | null) {
  void body?.cancel().catch(() => undefined);
}

async function responseBody(
  response: Response,
  limit: number,
  truncate: boolean,
  sink?: ((body: AsyncIterable<Uint8Array>) => Promise<void>) | false
): Promise<Uint8Array> {
  const tooLarge = () => new PublicFetchTooLarge(limit);
  const length = response.headers.get("content-length");
  if (!truncate && length && /^\d+$/.test(length) && Number(length) > limit) {
    discard(response.body);
    throw tooLarge();
  }
  if (!response.body) return new Uint8Array();

  if (sink === false) {
    discard(response.body);
    return new Uint8Array();
  }
  const reader = response.body.getReader();
  let total = 0;
  async function* limited() {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (total + value.length > limit) {
          if (!truncate) throw tooLarge();
          const tail = value.subarray(0, limit - total);
          total = limit;
          yield tail;
          return;
        }
        total += value.length;
        yield value;
      }
    } finally {
      discard(reader);
    }
  }
  if (sink) {
    try {
      await sink(limited());
    } finally {
      discard(reader);
    }
    return new Uint8Array();
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of limited()) chunks.push(chunk);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export type PublicAddress = { address: string; family: number };

/**
 * The addresses a host resolves to, once every one of them is public. A caller
 * that opens its own connection uses these, so the connection goes to the
 * address that was checked and a second lookup cannot return another one.
 * `FLAGSTAGE_ALLOW_PRIVATE_FETCH=1` in `env` lets private addresses through,
 * for local development. A host that does not resolve is always refused.
 */
export async function publicAddresses(
  hostname: string,
  options: { resolve?: Resolve; env?: Record<string, string | undefined> } = {}
): Promise<PublicAddress[]> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const resolve: Resolve = options.resolve ?? ((name) => lookup(name, { all: true }));
  const allowPrivate = (options.env ?? process.env).FLAGSTAGE_ALLOW_PRIVATE_FETCH === "1";
  const family = isIP(host);
  const addresses: PublicAddress[] =
    family > 0 ? [{ address: host, family }] : await resolve(host).catch(() => []);
  if (
    addresses.length === 0 ||
    (!allowPrivate && addresses.some((item) => isPrivateAddress(item.address)))
  ) {
    throw new Error(`${host} is not a public address, so it was not requested.`);
  }
  return addresses;
}

async function assertPublic(url: URL, resolve: Resolve): Promise<PublicAddress[]> {
  const refuse = () => new Error(`${url.origin} is not a public address, so it was not requested.`);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw refuse();
  return publicAddresses(url.hostname, { resolve, env: {} }).catch(() => {
    throw refuse();
  });
}

const DECODERS: Readonly<Record<string, () => Transform>> = {
  gzip: createGunzip,
  "x-gzip": createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress
};

/** How long a request may take to connect, to answer with headers, and to go quiet while its body arrives. */
export type PinnedTimeouts = { connectMs: number; headersMs: number; bodyMs: number };

/** The limits the global `fetch` applies: 10 seconds to connect, 300 each for headers and an idle body. */
const DEFAULT_TIMEOUTS: PinnedTimeouts = { connectMs: 10_000, headersMs: 300_000, bodyMs: 300_000 };

/**
 * Sends a request over a connection to one of `addresses`. The host name still
 * goes to the server, as the Host header and for TLS, but it is never looked up
 * again, so a name that answers the check with a public address and the
 * connection with a private one gets nothing. A server that does not connect,
 * answer, or keep sending in time is given up on, whether or not the caller
 * set a timeout.
 */
export function pinnedFetch(
  url: string,
  init: RequestInit,
  addresses: readonly PublicAddress[],
  timeouts: PinnedTimeouts = DEFAULT_TIMEOUTS
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const secure = target.protocol === "https:";
    const send = secure ? httpsRequest : httpRequest;
    const pinned: LookupFunction = (_host, options, callback) => {
      const found = addresses.map((item) => ({ address: item.address, family: item.family }));
      const first = found[0];
      if (!first) callback(new Error("No address to connect to."), "", 4);
      else if (options.all) callback(null, found);
      else callback(null, first.address, first.family);
    };
    let timer: NodeJS.Timeout | undefined;
    const within = (ms: number, what: string) => {
      clearTimeout(timer);
      timer = setTimeout(() => request.destroy(new Error(`${what} timed out.`)), ms);
      timer.unref();
    };
    const request = send(
      target,
      {
        method: init.method ?? "GET",
        headers: init.headers as Record<string, string>,
        agent: false,
        lookup: pinned,
        ...(init.signal ? { signal: init.signal } : {})
      },
      (incoming) => {
        clearTimeout(timer);
        try {
          const status = incoming.statusCode ?? 0;
          if (status < 200 || status > 599) {
            throw new Error(`The server answered with status ${status}.`);
          }
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (Array.isArray(value)) for (const item of value) headers.append(name, item);
            else if (value !== undefined) headers.set(name, value);
          }
          if (status === 204 || status === 205 || status === 304) {
            incoming.resume();
            resolve(new Response(null, { status, headers }));
            return;
          }
          incoming.setTimeout(timeouts.bodyMs, () =>
            incoming.destroy(new Error("The response body timed out."))
          );
          let body: Readable = incoming;
          const decoder = DECODERS[(headers.get("content-encoding") ?? "").trim().toLowerCase()];
          if (decoder) {
            body = pipeline(incoming, decoder(), () => undefined);
            headers.delete("content-encoding");
            headers.delete("content-length");
          }
          resolve(
            new Response(
              Readable.toWeb(body, {
                strategy: { highWaterMark: 1 }
              }) as unknown as ReadableStream<Uint8Array>,
              {
                status,
                headers
              }
            )
          );
        } catch (error) {
          incoming.destroy();
          request.destroy();
          reject(error);
        }
      }
    );
    within(timeouts.connectMs, "Connecting");
    request.on("socket", (socket) => {
      const connected = () => within(timeouts.headersMs, "Waiting for the response");
      if (secure) socket.once("secureConnect", connected);
      else socket.once("connect", connected);
    });
    request.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.on("close", () => clearTimeout(timer));
    request.end(typeof init.body === "string" ? init.body : undefined);
  });
}

const transport: RawFetch = (url, init, addresses) =>
  addresses.length > 0 ? pinnedFetch(url, init, addresses) : fetch(url, init);

/**
 * A fetch for addresses a person typed in. It resolves each host, including
 * every redirect, and refuses loopback, private, and link-local addresses, so
 * a server-side request cannot reach the app's own network. The connection
 * goes to the addresses that were checked.
 */
export function publicFetch(
  options: PublicFetchOptions = {}
): (start: string, request?: PublicRequest) => Promise<PublicResponse> {
  const http: RawFetch = options.fetch ?? transport;
  const resolve: Resolve = options.resolve ?? ((host) => lookup(host, { all: true }));
  const env = options.env ?? process.env;
  const allowPrivate = env.FLAGSTAGE_ALLOW_PRIVATE_FETCH === "1";
  const ceiling = options.maxBytes ?? MAX_PUBLIC_FETCH_BYTES;
  const userAgent = options.userAgent ?? "Flagstage";
  return async (start: string, request: PublicRequest = {}): Promise<PublicResponse> => {
    let url = new URL(start);
    for (let hop = 0; ; hop += 1) {
      const addresses = allowPrivate ? [] : await assertPublic(url, resolve);
      const signals = [
        ...(options.timeoutMs ? [AbortSignal.timeout(options.timeoutMs)] : []),
        ...(request.signal ? [request.signal] : [])
      ];
      const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
      const response = await http(
        url.toString(),
        {
          redirect: "manual",
          headers: { accept: options.accept ?? "*/*", "user-agent": userAgent },
          ...(signal ? { signal } : {})
        },
        addresses
      );
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        discard(response.body);
        if (hop >= MAX_REDIRECTS) throw new Error(`${start} redirected too many times.`);
        url = new URL(location, url);
        continue;
      }
      const contentType = response.headers.get("content-type") ?? "";
      let limit: number;
      let sink: ReturnType<NonNullable<PublicRequest["stream"]>>;
      try {
        limit = Math.min(ceiling, request.maxBytes?.(contentType) ?? ceiling);
        sink = request.stream?.(contentType, response.status);
      } catch (error) {
        discard(response.body);
        throw error;
      }
      return {
        status: response.status,
        body: await responseBody(response, limit, request.truncate === true, sink),
        contentType,
        url: url.toString()
      };
    }
  };
}
