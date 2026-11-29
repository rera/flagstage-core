import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { publicFetch, type PublicResponse } from "@flagstage/core";
import {
  embedSettingsSchema,
  oembedRequestUrl,
  providerById,
  renderPending,
  type EmbedProvider
} from "@flagstage/plugins";
import { MemoryBlobStore, embedCacheKey } from "@flagstage/storage";

import { EMBED_CACHE_TTL_MS, EmbedStage, type EmbedFetch } from "./embeds";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);

type Reply = { status?: number; json?: unknown; text?: string; body?: Uint8Array };

function network(table: Record<string, Reply>) {
  const requests: string[] = [];
  const respond: EmbedFetch = async (url) => {
    requests.push(url);
    const reply = table[url];
    if (!reply) return { status: 404, body: new Uint8Array(), contentType: "text/plain", url };
    const body =
      reply.body ??
      encoder.encode(reply.json !== undefined ? JSON.stringify(reply.json) : (reply.text ?? ""));
    return { status: reply.status ?? 200, body, contentType: "application/octet-stream", url };
  };
  return { requests, respond };
}

const frame = (src: string) => `<iframe src="${src}" width="640" height="360"></iframe>`;

const SERVICES: Array<{
  id: string;
  page: string;
  title: string;
  src: string;
  thumbnail: string;
}> = [
  {
    id: "youtube",
    page: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    title: "Venue tour",
    src: "https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed",
    thumbnail: "https://i.ytimg.example/dQw4w9WgXcQ.jpg"
  },
  {
    id: "vimeo",
    page: "https://vimeo.com/123456789",
    title: "Harbor reel",
    src: "https://player.vimeo.com/video/123456789?h=abcdef1234",
    thumbnail: "https://i.vimeocdn.example/1.jpg"
  },
  {
    id: "spotify",
    page: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
    title: "Quiet Trail",
    src: "https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC",
    thumbnail: "https://image-cdn.example/cover.jpg"
  },
  {
    id: "soundcloud",
    page: "https://soundcloud.com/acme-radio/morning-set",
    title: "Morning set",
    src: "https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1",
    thumbnail: "https://i1.sndcdn.example/art.jpg"
  },
  {
    id: "dailymotion",
    page: "https://www.dailymotion.com/video/x8abc12",
    title: "Gate repair",
    src: "https://www.dailymotion.com/embed/video/x8abc12",
    thumbnail: "https://s1.dmcdn.example/abc.jpg"
  },
  {
    id: "loom",
    page: "https://www.loom.com/share/0a1b2c3d4e5f60718293a4b5c6d7e8f9",
    title: "Walkthrough",
    src: "https://www.loom.com/embed/0a1b2c3d4e5f60718293a4b5c6d7e8f9",
    thumbnail: "https://cdn.loom.example/t.jpg"
  }
];

function servicesTable(): Record<string, Reply> {
  const table: Record<string, Reply> = {};
  for (const service of SERVICES) {
    const provider = providerById(service.id) as EmbedProvider;
    table[oembedRequestUrl(provider.endpoint, service.page)] = {
      json: {
        type: "video",
        title: service.title,
        provider_name: provider.label,
        width: 640,
        height: 360,
        thumbnail_url: service.thumbnail,
        thumbnail_width: 1,
        thumbnail_height: 1,
        html: frame(service.src)
      }
    };
    table[service.thumbnail] = { body: PNG };
  }
  return table;
}

const MEDIA_PAGE = "https://media.example.org/v/9";
const MEDIA_ENDPOINT =
  "https://media.example.org/oembed?url=https%3A%2F%2Fmedia.example.org%2Fv%2F9";

function mediaTable(extra: Record<string, Reply> = {}): Record<string, Reply> {
  return {
    [MEDIA_PAGE]: {
      text: `<html><head><link rel="alternate" type="application/json+oembed" href="${MEDIA_ENDPOINT}"></head></html>`
    },
    [MEDIA_ENDPOINT]: {
      json: {
        type: "video",
        title: "Open day",
        provider_name: "Example Media",
        width: 800,
        height: 450,
        thumbnail_url: "https://media.example.org/t/9.png",
        html: frame("https://media.example.org/embed/9")
      }
    },
    "https://media.example.org/t/9.png": { body: PNG },
    ...extra
  };
}

function stageFor(
  net: ReturnType<typeof network>,
  options: {
    store?: MemoryBlobStore;
    stored?: Set<string>;
    now?: () => number;
    maxLookups?: number;
    fetchImage?: EmbedFetch;
    settings?: Record<string, unknown>;
  } = {}
) {
  const store = options.store ?? new MemoryBlobStore();
  const stored = options.stored ?? new Set<string>();
  const written = new Map<string, Uint8Array>();
  const stage = new EmbedStage({
    settings: embedSettingsSchema.parse(options.settings ?? {}),
    store,
    siteId: "site-embeds",
    fetch: net.respond,
    fetchImage: options.fetchImage ?? net.respond,
    stored,
    async write(key, body) {
      const hash = createHash("sha256").update(body).digest("hex");
      stored.add(hash);
      written.set(key, body);
      return hash;
    },
    ...(options.now ? { now: options.now } : {}),
    ...(options.maxLookups ? { maxLookups: options.maxLookups } : {})
  });
  return { stage, store, stored, written };
}

const pageOf = (...urls: Array<[string, string]>) =>
  `<html><head></head><body>${urls.map(([url, title]) => renderPending(url, title)).join("")}</body></html>`;

describe("the embed step resolves through oEmbed", () => {
  it.each(SERVICES)(
    "$id: asks only the service's endpoint, copies the thumbnail, and publishes a facade with no frame",
    async (service) => {
      const net = network(servicesTable());
      const { stage, written } = stageFor(net);
      const html = await stage.page("a.html", pageOf([service.page, ""]));
      const provider = providerById(service.id) as EmbedProvider;
      expect(net.requests).toEqual([
        oembedRequestUrl(provider.endpoint, service.page),
        service.thumbnail
      ]);
      expect(html).toContain('data-embed="facade"');
      expect(html).toContain(`data-provider="${service.id}"`);
      expect(html).toContain(`<span class="fs-embed-title">${service.title}</span>`);
      expect(html).toMatch(/<img class="fs-embed-thumb" src="\/assets\/embed\/[0-9a-f]{16}\.png"/);
      expect(html).not.toContain("<iframe");
      expect(html).not.toContain(service.thumbnail);
      expect([...written.keys()]).toHaveLength(1);
      expect(Object.keys(stage.variants())).toEqual([...written.keys()]);
      const privacy = html.match(/data-src="([^"]+)"/)?.[1] ?? "";
      expect(privacy.replaceAll("&amp;", "&")).toContain(new URL(service.src).pathname);
    }
  );

  it("uses the privacy players by default, and the service's own with privacy off", async () => {
    const youtube = SERVICES[0]!;
    const vimeo = SERVICES[1]!;
    const net = network(servicesTable());
    const html = await stageFor(net).stage.page(
      "a.html",
      pageOf([youtube.page, ""], [vimeo.page, ""])
    );
    expect(html).toContain(
      'data-src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?feature=oembed"'
    );
    expect(html).toContain("dnt=1");
    const open = await stageFor(net, { settings: { privacy: false } }).stage.page(
      "a.html",
      pageOf([youtube.page, ""])
    );
    expect(open).toContain('data-src="https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed"');
  });

  it("discovers the oEmbed endpoint of a service it has no entry for, and allows only that service's frame hosts", async () => {
    const net = network(mediaTable());
    const html = await stageFor(net).stage.page("a.html", pageOf([MEDIA_PAGE, ""]));
    expect(net.requests).toEqual([MEDIA_PAGE, MEDIA_ENDPOINT, "https://media.example.org/t/9.png"]);
    expect(html).toContain('data-embed="facade"');
    expect(html).toContain('data-src="https://media.example.org/embed/9"');
    expect(html).toContain('<span class="fs-embed-provider">Example Media</span>');
    expect(html).not.toContain("data-provider=");

    const hostile = network(
      mediaTable({
        [MEDIA_ENDPOINT]: {
          json: {
            type: "rich",
            title: "Open day",
            html: `<script>alert(1)</script>${frame("https://evil.example.net/embed/9")}`
          }
        }
      })
    );
    const card = await stageFor(hostile).stage.page("a.html", pageOf([MEDIA_PAGE, ""]));
    expect(card).toContain('data-embed="card"');
    expect(card).not.toContain("evil.example.net");
    expect(card).not.toContain("<script");
    expect(card).toContain("Open day");
  });

  it("keeps a plain link when the service has nothing to give", async () => {
    const net = network({
      [MEDIA_PAGE]: { text: "<html><head></head></html>" },
      "https://nowhere.example.net/x": { status: 404 }
    });
    const { stage } = stageFor(net);
    const page = pageOf([MEDIA_PAGE, "Open day"], ["https://nowhere.example.net/x", ""]);
    const html = await stage.page("a.html", page);
    expect(html).toBe(page);
    const stats = stage.stats();
    expect(stats.unresolved).toBe(2);
    expect(stats.failures[MEDIA_PAGE]).toMatch(/does not advertise/);
    expect(stats.failures["https://nowhere.example.net/x"]).toMatch(/404/);
    expect(stage.variants()).toEqual({});
  });

  it("gives a card with no thumbnail when the thumbnail is not an image, is missing, or is on a private host", async () => {
    for (const reply of [
      { text: "<html>not an image</html>" },
      { status: 500 },
      undefined
    ] as Array<Reply | undefined>) {
      const table = mediaTable();
      if (reply) table["https://media.example.org/t/9.png"] = reply;
      else delete table["https://media.example.org/t/9.png"];
      const html = await stageFor(network(table)).stage.page("a.html", pageOf([MEDIA_PAGE, ""]));
      expect(html).toContain('data-embed="facade"');
      expect(html).not.toContain("<img");
    }
  });

  it("asks once per address however many pages use it", async () => {
    const net = network(servicesTable());
    const { stage } = stageFor(net);
    const youtube = SERVICES[0]!;
    const pages = await Promise.all(
      ["a", "b", "c"].map((name) => stage.page(`${name}.html`, pageOf([youtube.page, ""])))
    );
    expect(net.requests).toHaveLength(2);
    expect(new Set(pages).size).toBe(1);
    expect(stage.stats()).toMatchObject({ pages: 3, rewritten: 3, resolved: 1 });
  });

  it("leaves pages with no embed alone and asks nothing", async () => {
    const net = network({});
    const { stage } = stageFor(net);
    expect(await stage.page("a.html", "<p>none</p>")).toBe("<p>none</p>");
    expect(await stage.page("a.css", pageOf([SERVICES[0]!.page, ""]))).toBe(
      pageOf([SERVICES[0]!.page, ""])
    );
    expect(net.requests).toEqual([]);
  });
});

describe("the cache", () => {
  it("is kept for the site, and a later build answers from it without asking anyone", async () => {
    const net = network(servicesTable());
    const first = stageFor(net);
    const youtube = SERVICES[0]!;
    const before = await first.stage.page("a.html", pageOf([youtube.page, ""]));
    await first.stage.finish();
    expect(await first.store.get(embedCacheKey("site-embeds"))).not.toBeNull();

    const quiet = network({});
    const second = stageFor(quiet, { store: first.store, stored: first.stored });
    const after = await second.stage.page("a.html", pageOf([youtube.page, ""]));
    expect(quiet.requests).toEqual([]);
    expect(after).toBe(before);
    expect(second.stage.stats()).toMatchObject({ cached: 1, resolved: 0 });
    await second.stage.finish();
  });

  it("copies the thumbnail again when the pool no longer holds it, and asks no service", async () => {
    const net = network(servicesTable());
    const first = stageFor(net);
    const youtube = SERVICES[0]!;
    await first.stage.page("a.html", pageOf([youtube.page, ""]));
    await first.stage.finish();

    const again = network(servicesTable());
    const second = stageFor(again, { store: first.store });
    const html = await second.stage.page("a.html", pageOf([youtube.page, ""]));
    expect(again.requests).toEqual([youtube.thumbnail]);
    expect(html).toContain("fs-embed-thumb");
    expect(second.written.size).toBe(1);
  });

  it("asks again after a month, and keeps the old answer when the service is down", async () => {
    let clock = 1_000_000;
    const net = network(servicesTable());
    const first = stageFor(net, { now: () => clock });
    const youtube = SERVICES[0]!;
    const before = await first.stage.page("a.html", pageOf([youtube.page, ""]));
    await first.stage.finish();

    clock += EMBED_CACHE_TTL_MS + 1;
    const down = network({});
    const second = stageFor(down, { store: first.store, stored: first.stored, now: () => clock });
    const after = await second.stage.page("a.html", pageOf([youtube.page, ""]));
    expect(down.requests).toHaveLength(1);
    expect(after).toBe(before);
    expect(second.stage.stats().unresolved).toBe(1);

    const revived = network(servicesTable());
    const third = stageFor(revived, { store: first.store, stored: first.stored, now: () => clock });
    await third.stage.page("a.html", pageOf([youtube.page, ""]));
    expect(revived.requests[0]).toContain("oembed");
    expect(third.stage.stats().resolved).toBe(1);
  });

  it("ignores a cache file it cannot read", async () => {
    const store = new MemoryBlobStore();
    await store.put(embedCacheKey("site-embeds"), encoder.encode("{not json"));
    const net = network(servicesTable());
    const html = await stageFor(net, { store }).stage.page(
      "a.html",
      pageOf([SERVICES[0]!.page, ""])
    );
    expect(html).toContain('data-embed="facade"');
    await store.put(
      embedCacheKey("site-embeds"),
      encoder.encode(JSON.stringify({ version: 1, entries: { x: { at: "now" } } }))
    );
    const again = await stageFor(network(servicesTable()), { store }).stage.page(
      "a.html",
      pageOf([SERVICES[0]!.page, ""])
    );
    expect(again).toContain('data-embed="facade"');
  });
});

describe("a bounded number of lookups", () => {
  it("asks about at most the limit per build, leaves the rest as links, and finishes them next time", async () => {
    const table = servicesTable();
    const net = network(table);
    const first = stageFor(net, { maxLookups: 2 });
    const page = pageOf(...SERVICES.map((service): [string, string] => [service.page, ""]));
    const html = await first.stage.page("a.html", page);
    expect(html.match(/data-embed="facade"/g)).toHaveLength(2);
    expect(html.match(/data-embed="link"/g)).toHaveLength(4);
    expect(first.stage.stats()).toMatchObject({ resolved: 2, deferred: 4 });
    await first.stage.finish();

    const next = network(table);
    const second = stageFor(next, { store: first.store, stored: first.stored, maxLookups: 10 });
    const done = await second.stage.page("a.html", page);
    expect(done.match(/data-embed="facade"/g)).toHaveLength(6);
    expect(second.stage.stats()).toMatchObject({ cached: 2, resolved: 4 });
  });

  it("never runs more than four lookups at once", async () => {
    let active = 0;
    let peak = 0;
    const table = servicesTable();
    const respond: EmbedFetch = async (url) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      const reply = table[url];
      const body = reply?.body ?? encoder.encode(JSON.stringify(reply?.json ?? {}));
      return { status: reply ? 200 : 404, body, contentType: "", url };
    };
    const urls = Array.from(
      { length: 12 },
      (_item, index) => `https://vimeo.com/${100000 + index}`
    );
    for (const [index, url] of urls.entries()) {
      const provider = providerById("vimeo") as EmbedProvider;
      table[oembedRequestUrl(provider.endpoint, url)] = {
        json: {
          type: "video",
          title: `Clip ${index}`,
          html: frame("https://player.vimeo.com/video/1")
        }
      };
    }
    const stage = new EmbedStage({
      settings: embedSettingsSchema.parse({}),
      store: new MemoryBlobStore(),
      siteId: "s",
      fetch: respond,
      fetchImage: respond,
      stored: new Set(),
      write: async () => ""
    });
    await stage.page("a.html", pageOf(...urls.map((url): [string, string] => [url, ""])));
    expect(peak).toBeLessThanOrEqual(4);
    expect(stage.stats().resolved).toBe(12);
  });
});

describe("requests go through the public address guard", () => {
  const resolve = async (host: string) => [
    { address: host === "internal.example.org" ? "10.0.0.5" : "93.184.216.34", family: 4 }
  ];

  function guarded(table: Record<string, Reply>) {
    const seen: string[] = [];
    const raw = async (url: string): Promise<Response> => {
      seen.push(url);
      const reply = table[url];
      if (!reply) return new Response("missing", { status: 404 });
      const body: BodyInit = reply.body
        ? new Blob([reply.body as BlobPart])
        : reply.json !== undefined
          ? JSON.stringify(reply.json)
          : (reply.text ?? "");
      return new Response(body, { status: reply.status ?? 200 });
    };
    const fetch: EmbedFetch = (url): Promise<PublicResponse> =>
      publicFetch({ fetch: raw, resolve, env: {} })(url);
    return { seen, fetch };
  }

  it("never requests an endpoint a page advertises on a private address", async () => {
    const table = mediaTable({
      [MEDIA_PAGE]: {
        text: '<link rel="alternate" type="application/json+oembed" href="http://169.254.169.254/latest/meta-data">'
      }
    });
    const { seen, fetch } = guarded(table);
    const net = network({});
    const stage = new EmbedStage({
      settings: embedSettingsSchema.parse({}),
      store: new MemoryBlobStore(),
      siteId: "s",
      fetch,
      fetchImage: net.respond,
      stored: new Set(),
      write: async () => ""
    });
    const page = pageOf([MEDIA_PAGE, ""]);
    expect(await stage.page("a.html", page)).toBe(page);
    expect(seen).toEqual([MEDIA_PAGE]);
    expect(stage.stats().failures[MEDIA_PAGE]).toMatch(/not a public address/);
  });

  it("refuses a page address on a private host and a redirect into one, and a thumbnail there", async () => {
    const { seen, fetch } = guarded({
      "https://redirect.example.org/v": { status: 200, text: "" }
    });
    const stage = new EmbedStage({
      settings: embedSettingsSchema.parse({}),
      store: new MemoryBlobStore(),
      siteId: "s",
      fetch,
      fetchImage: fetch,
      stored: new Set(),
      write: async () => ""
    });
    const private1 = "http://internal.example.org/v/1";
    const private2 = "http://127.0.0.1:8080/v/2";
    const html = pageOf([private1, ""], [private2, ""]);
    expect(await stage.page("a.html", html)).toBe(html);
    expect(seen).toEqual([]);
    expect(
      Object.values(stage.stats().failures).every((reason) => /not a public/.test(reason))
    ).toBe(true);

    const table = mediaTable();
    const answer = table[MEDIA_ENDPOINT] as { json: Record<string, unknown> };
    answer.json.thumbnail_url = "http://10.0.0.5/secret.png";
    const second = guarded(table);
    const withThumb = new EmbedStage({
      settings: embedSettingsSchema.parse({}),
      store: new MemoryBlobStore(),
      siteId: "s",
      fetch: second.fetch,
      fetchImage: second.fetch,
      stored: new Set(),
      write: async () => ""
    });
    const out = await withThumb.page("a.html", pageOf([MEDIA_PAGE, ""]));
    expect(out).toContain('data-embed="facade"');
    expect(out).not.toContain("<img");
    expect(second.seen).not.toContain("http://10.0.0.5/secret.png");
  });
});

describe("what the saved answers hold", () => {
  it("is values the code checked, never a service's markup", async () => {
    const table = mediaTable({
      [MEDIA_ENDPOINT]: {
        json: {
          type: "rich",
          title: "Open day",
          html: `<div onclick="x()"><script>alert(1)</script>${frame("https://media.example.org/embed/9")}</div>`,
          width: 800,
          height: 450
        }
      }
    });
    const { stage, store } = stageFor(network(table));
    await stage.page("a.html", pageOf([MEDIA_PAGE, ""]));
    await stage.finish();
    const saved = decoder.decode((await store.get(embedCacheKey("site-embeds")))!.body);
    expect(saved).not.toContain("script");
    expect(saved).not.toContain("onclick");
    expect(saved).toContain("https://media.example.org/embed/9");
  });
});
