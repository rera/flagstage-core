import { describe, expect, it } from "vitest";

import { publicFetch } from "./public-fetch";

const resolve = async (host: string) => [
  { address: host === "internal.example.com" ? "10.0.0.5" : "93.184.216.34", family: 4 }
];

describe("public fetch options", () => {
  it("sends the given accept and user agent, and reports the address after redirects", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetch = async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return url.endsWith("/old")
        ? new Response(null, { status: 301, headers: { location: "/new" } })
        : new Response("ok", { headers: { "content-type": "text/plain" } });
    };
    const response = await publicFetch({
      fetch,
      resolve,
      env: {},
      accept: "application/json",
      userAgent: "TestAgent"
    })("https://www.example.com/old");
    expect(response.url).toBe("https://www.example.com/new");
    expect(response.contentType).toBe("text/plain");
    expect(seen[0]?.init.headers).toEqual({
      accept: "application/json",
      "user-agent": "TestAgent"
    });
  });

  it("stops reading a body that passes the byte limit, declared or not", async () => {
    const declared = async () =>
      new Response("x", { headers: { "content-length": String(3 * 1024 * 1024) } });
    await expect(
      publicFetch({ fetch: declared, resolve, env: {}, maxBytes: 1024 * 1024 })(
        "https://www.example.com/a"
      )
    ).rejects.toThrow(/1 MB public fetch limit/);
    const streamed = async () => new Response(new Uint8Array(2048));
    await expect(
      publicFetch({ fetch: streamed, resolve, env: {}, maxBytes: 1024 })(
        "https://www.example.com/a"
      )
    ).rejects.toThrow(/public fetch limit/);
  });

  it("gives each request a timeout signal when asked, and refuses private hosts before any request", async () => {
    let signal: AbortSignal | null | undefined;
    const fetch = async (_url: string, init: RequestInit) => {
      signal = init.signal;
      return new Response("ok");
    };
    await publicFetch({ fetch, resolve, env: {}, timeoutMs: 1000 })("https://www.example.com/");
    expect(signal).toBeInstanceOf(AbortSignal);
    let called = false;
    await expect(
      publicFetch({
        fetch: async () => {
          called = true;
          return new Response("no");
        },
        resolve,
        env: {}
      })("https://internal.example.com/oembed")
    ).rejects.toThrow(/not a public/);
    expect(called).toBe(false);
  });
});
