import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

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
  ["::", 128],
  ["::1", 128],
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

type RawFetch = (url: string, init: RequestInit) => Promise<Response>;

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

async function responseBody(response: Response, limit: number): Promise<Uint8Array> {
  const tooLarge = () =>
    new Error(`The response is larger than the ${megabytes(limit)} public fetch limit.`);
  const length = response.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > limit) throw tooLarge();
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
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

async function assertPublic(url: URL, resolve: Resolve): Promise<void> {
  const refuse = () => new Error(`${url.origin} is not a public address, so it was not requested.`);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw refuse();
  await publicAddresses(url.hostname, { resolve, env: {} }).catch(() => {
    throw refuse();
  });
}

/**
 * A fetch for addresses a person typed in. It resolves each host, including
 * every redirect, and refuses loopback, private, and link-local addresses, so
 * a server-side request cannot reach the app's own network.
 */
export function publicFetch(
  options: PublicFetchOptions = {}
): (start: string) => Promise<PublicResponse> {
  const http: RawFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const resolve: Resolve = options.resolve ?? ((host) => lookup(host, { all: true }));
  const env = options.env ?? process.env;
  const allowPrivate = env.FLAGSTAGE_ALLOW_PRIVATE_FETCH === "1";
  const limit = options.maxBytes ?? MAX_PUBLIC_FETCH_BYTES;
  const userAgent = options.userAgent ?? "Flagstage";
  return async (start: string): Promise<PublicResponse> => {
    let url = new URL(start);
    for (let hop = 0; ; hop += 1) {
      if (!allowPrivate) await assertPublic(url, resolve);
      const response = await http(url.toString(), {
        redirect: "manual",
        headers: { accept: options.accept ?? "*/*", "user-agent": userAgent },
        ...(options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {})
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        if (hop >= MAX_REDIRECTS) throw new Error(`${start} redirected too many times.`);
        url = new URL(location, url);
        continue;
      }
      return {
        status: response.status,
        body: await responseBody(response, limit),
        contentType: response.headers.get("content-type") ?? "",
        url: url.toString()
      };
    }
  };
}
