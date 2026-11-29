import { describe, expect, it } from "vitest";

import { defaultFetch } from "./fetch-page";
import { isPrivateAddress, publicFetch } from "./public-fetch";

type Hop = { status: number; location?: string };

function fakeFetch(hops: Record<string, Hop>) {
  const seen: string[] = [];
  const fetch = async (url: string) => {
    seen.push(url);
    const hop = hops[url] ?? { status: 200 };
    return new Response(hop.status >= 300 && hop.status < 400 ? null : "ok", {
      status: hop.status,
      headers: hop.location ? { location: hop.location } : { "content-type": "text/html" }
    });
  };
  return { fetch, seen };
}

const resolve = async (host: string) => {
  const table: Record<string, string> = {
    "www.example.com": "93.184.216.34",
    localhost: "127.0.0.1",
    "internal.example.com": "10.0.0.5",
    "v6.example.com": "fd00::1"
  };
  const address = table[host] ?? host;
  return [{ address, family: address.includes(":") ? 6 : 4 }];
};

describe("public fetch", () => {
  it("protects the default importer fetch from private addresses", async () => {
    const original = globalThis.fetch;
    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return new Response("private");
    };
    try {
      await expect(defaultFetch("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(
        /not a public/
      );
      expect(called).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1"
  ])("treats %s as private", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["93.184.216.34", "2606:2800:220:1::1"])("treats %s as public", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });

  it("fetches a public page", async () => {
    const { fetch, seen } = fakeFetch({});
    const page = await publicFetch({ fetch, resolve, env: {} })("https://www.example.com/a");
    expect(page?.status).toBe(200);
    expect(seen).toEqual(["https://www.example.com/a"]);
  });

  it("refuses a response whose declared size exceeds the public fetch limit", async () => {
    const fetch = async () =>
      new Response("x", { headers: { "content-length": String(32 * 1024 * 1024 + 1) } });
    await expect(
      publicFetch({ fetch, resolve, env: {} })("https://www.example.com/large")
    ).rejects.toThrow(/32 MB/);
  });

  it.each([
    "http://localhost:8080/",
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://internal.example.com/health",
    "http://v6.example.com/",
    "file:///etc/passwd"
  ])("refuses %s without requesting it", async (url) => {
    const { fetch, seen } = fakeFetch({});
    await expect(publicFetch({ fetch, resolve, env: {} })(url)).rejects.toThrow(/not a public/);
    expect(seen).toEqual([]);
  });

  it("checks every redirect", async () => {
    const { fetch, seen } = fakeFetch({
      "https://www.example.com/go": { status: 302, location: "http://169.254.169.254/latest" }
    });
    await expect(
      publicFetch({ fetch, resolve, env: {} })("https://www.example.com/go")
    ).rejects.toThrow(/not a public/);
    expect(seen).toEqual(["https://www.example.com/go"]);
  });

  it("follows a public redirect", async () => {
    const { fetch, seen } = fakeFetch({
      "https://www.example.com/old": { status: 301, location: "/new" }
    });
    const page = await publicFetch({ fetch, resolve, env: {} })("https://www.example.com/old");
    expect(page?.status).toBe(200);
    expect(seen).toEqual(["https://www.example.com/old", "https://www.example.com/new"]);
  });

  it("lets an operator allow private addresses for local development", async () => {
    const { fetch } = fakeFetch({});
    const page = await publicFetch({
      fetch,
      resolve,
      env: { FLAGSTAGE_ALLOW_PRIVATE_FETCH: "1" }
    })("http://127.0.0.1:4003/");
    expect(page?.status).toBe(200);
  });
});
