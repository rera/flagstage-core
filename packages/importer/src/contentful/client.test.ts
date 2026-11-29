import { describe, expect, it } from "vitest";

import { CdaClient, ContentfulApiError, type ApiFetch } from "./client";

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  const real = new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers
  });
  return { status, headers: real.headers, text: () => real.text() };
}

function client(fetch: ApiFetch, extra: { attempts?: number } = {}) {
  const sleeps: number[] = [];
  const instance = new CdaClient({
    base: "https://cdn.contentful.com",
    spaceId: "sp",
    environment: "master",
    accessToken: "secret-token-value",
    fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    maxAttempts: extra.attempts ?? 4
  });
  return { instance, sleeps };
}

describe("CdaClient", () => {
  it("waits the time the API names on a 429, then retries", async () => {
    let calls = 0;
    const { instance, sleeps } = client(async () => {
      calls += 1;
      return calls < 3
        ? response(429, {}, { "x-contentful-ratelimit-reset": "2" })
        : response(200, {
            sys: { type: "Array" },
            items: [{ code: "en-US", default: true, fallbackCode: null }]
          });
    });
    expect(await instance.locales()).toHaveLength(1);
    expect(calls).toBe(3);
    expect(sleeps.filter((ms) => ms === 2000)).toHaveLength(2);
  });

  it("backs off on a server error and gives up after the attempts", async () => {
    let calls = 0;
    const { instance, sleeps } = client(async () => {
      calls += 1;
      return response(503, "down");
    });
    await expect(instance.locales()).rejects.toMatchObject({ status: 503 });
    expect(calls).toBe(4);
    expect(sleeps.filter((ms) => ms >= 500)).toEqual([500, 1000, 2000, 4000]);
  });

  it("gives each failure a plain message", async () => {
    for (const [status, pattern] of [
      [401, /did not accept the access token/],
      [403, /cannot read that environment/],
      [404, /did not find that space or environment/]
    ] as const) {
      const { instance } = client(async () => response(status, { message: "x", requestId: "r1" }));
      const error = await instance.locales().catch((caught: ContentfulApiError) => caught);
      expect(error).toBeInstanceOf(ContentfulApiError);
      expect((error as ContentfulApiError).message).toMatch(pattern);
      expect((error as ContentfulApiError).message).not.toContain("secret-token-value");
      expect((error as ContentfulApiError).requestId).toBe("r1");
    }
  });

  it("never puts the token in a URL", async () => {
    const urls: string[] = [];
    const { instance } = client(async (url, init) => {
      urls.push(url);
      expect(init.headers.authorization).toBe("Bearer secret-token-value");
      return response(200, { sys: { type: "Array" }, items: [], total: 0 });
    });
    await instance.contentTypes();
    await instance.entries({ contentType: "story", max: 5, pagination: "skip" });
    expect(urls.join("\n")).not.toContain("secret-token-value");
    expect(urls.join("\n")).not.toContain("access_token");
  });

  it("only follows sync pages on its own base, so the token goes nowhere else", async () => {
    const urls: string[] = [];
    const pages = [
      {
        items: [],
        nextPageUrl: "https://evil.example/spaces/sp/environments/master/sync?sync_token=p2"
      },
      {
        items: [],
        nextSyncUrl: "https://elsewhere.example/spaces/sp/environments/master/sync?sync_token=done"
      }
    ];
    const { instance } = client(async (url) => {
      urls.push(url);
      return response(200, { sys: { type: "Array" }, ...pages.shift() });
    });
    const result = await instance.sync({ params: { type: "Entry", contentType: "story" } });
    expect(result.nextSyncToken).toBe("done");
    expect(urls.every((url) => url.startsWith("https://cdn.contentful.com/"))).toBe(true);
    expect(urls[0]).toContain("initial=true");
    expect(urls[0]).toContain("content_type=story");
    expect(urls[1]).toContain("sync_token=p2");
  });

  it("reads deletions in either shape the docs show", async () => {
    const { instance } = client(async () =>
      response(200, {
        sys: { type: "Array" },
        items: [{ sys: { id: "a", type: "DeletedEntry" } }, { id: "b", type: "DeletedAsset" }],
        nextSyncUrl: "https://cdn.contentful.com/spaces/sp/sync?sync_token=t"
      })
    );
    const result = await instance.sync({ token: "x" });
    expect(result.deletedEntries).toEqual(["a"]);
    expect(result.deletedAssets).toEqual(["b"]);
  });

  it("follows cursor pages until the API stops sending a next link", async () => {
    const queries: string[] = [];
    const { instance } = client(async (url) => {
      const parsed = new URL(url);
      queries.push(parsed.search);
      const next = parsed.searchParams.get("pageNext");
      const id = next ?? "first";
      return response(200, {
        sys: { type: "Array" },
        limit: 1,
        items: [{ sys: { id, type: "Entry", contentType: { sys: { id: "story" } } }, fields: {} }],
        pages: next ? {} : { next: "/spaces/sp/environments/master/entries?pageNext=abc" }
      });
    });
    const result = await instance.entries({
      contentType: "story",
      max: null,
      pageSize: 1,
      pagination: "cursor"
    });
    expect(result.entries.map((entry) => entry.sys.id)).toEqual(["first", "abc"]);
    expect(queries[0]).toContain("cursor=true");
    expect(queries[1]).toContain("pageNext=abc");
  });
});
