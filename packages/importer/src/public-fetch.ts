import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

import { CRAWLER_USER_AGENT } from "./discover";
import type { Fetched, PageFetch } from "./types";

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
};

const MAX_REDIRECTS = 10;
export const MAX_PUBLIC_FETCH_BYTES = 32 * 1024 * 1024;

async function responseBody(response: Response): Promise<Uint8Array> {
  const length = response.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > MAX_PUBLIC_FETCH_BYTES) {
    throw new Error("The response is larger than the 32 MB public fetch limit.");
  }
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PUBLIC_FETCH_BYTES) {
      await reader.cancel();
      throw new Error("The response is larger than the 32 MB public fetch limit.");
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

async function assertPublic(url: URL, resolve: Resolve): Promise<void> {
  const refuse = () => new Error(`${url.origin} is not a public address, so it was not requested.`);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw refuse();
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await resolve(host).catch(() => []);
  if (addresses.length === 0 || addresses.some((item) => isPrivateAddress(item.address))) {
    throw refuse();
  }
}

/**
 * A page fetch for addresses a person typed in. It resolves each host,
 * including every redirect, and refuses loopback, private, and link-local
 * addresses, so a server-side request cannot reach the app's own network.
 */
export function publicFetch(options: PublicFetchOptions = {}): PageFetch {
  const http: RawFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const resolve: Resolve = options.resolve ?? ((host) => lookup(host, { all: true }));
  const env = options.env ?? process.env;
  const allowPrivate = env.FLAGSTAGE_ALLOW_PRIVATE_FETCH === "1";
  return async (start: string): Promise<Fetched> => {
    let url = new URL(start);
    for (let hop = 0; ; hop += 1) {
      if (!allowPrivate) await assertPublic(url, resolve);
      const response = await http(url.toString(), {
        redirect: "manual",
        headers: { accept: "*/*", "user-agent": CRAWLER_USER_AGENT }
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        if (hop >= MAX_REDIRECTS) throw new Error(`${start} redirected too many times.`);
        url = new URL(location, url);
        continue;
      }
      return {
        status: response.status,
        body: await responseBody(response),
        contentType: response.headers.get("content-type") ?? ""
      };
    }
  };
}
