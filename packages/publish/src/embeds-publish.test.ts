import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PLUGINS_PATH,
  oembedRequestUrl,
  providerById,
  type EmbedProvider
} from "@flagstage/plugins";
import {
  CountingBlobStore,
  MemoryBlobStore,
  commitSourceTree,
  embedCacheKey,
  outputObjectKey,
  readOutputManifest,
  snapshotPrefix,
  type SourceManifest
} from "@flagstage/storage";

import { MAX_EMBED_LOOKUPS, EMBED_RETRY_AFTER_MS } from "./embeds";
import { materializeOutput } from "./materialize";

const SITE = "site-embeds-publish";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);

const YOUTUBE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const MEDIA_PAGE = "https://media.example.org/v/9";
const MEDIA_ENDPOINT =
  "https://media.example.org/oembed?url=https%3A%2F%2Fmedia.example.org%2Fv%2F9";
const BROKEN = "https://broken.example.org/v/1";

const requests: string[] = [];

function answer(body: BodyInit, type = "application/json"): Response {
  return new Response(body, { status: 200, headers: { "content-type": type } });
}

function serve(url: string): Response {
  const youtube = providerById("youtube") as EmbedProvider;
  if (url === oembedRequestUrl(youtube.endpoint, YOUTUBE)) {
    return answer(
      JSON.stringify({
        type: "video",
        title: "Venue tour",
        provider_name: "YouTube",
        width: 480,
        height: 270,
        thumbnail_url: "https://i.ytimg.example/dQw4w9WgXcQ.png",
        html: '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed"></iframe>'
      })
    );
  }
  if (url === "https://i.ytimg.example/dQw4w9WgXcQ.png") return answer(PNG, "image/png");
  const vimeo = providerById("vimeo") as EmbedProvider;
  if (url.startsWith(`${vimeo.endpoint}?`)) {
    const id = new URL(new URL(url).searchParams.get("url") ?? "").pathname.slice(1);
    return answer(
      JSON.stringify({
        type: "video",
        title: `Clip ${id}`,
        width: 640,
        height: 360,
        html: `<iframe src="https://player.vimeo.com/video/${id}"></iframe>`
      })
    );
  }
  if (url === MEDIA_PAGE) {
    return answer(
      `<html><head><link rel="alternate" type="application/json+oembed" href="${MEDIA_ENDPOINT}"></head></html>`,
      "text/html"
    );
  }
  if (url === MEDIA_ENDPOINT) {
    return answer(
      JSON.stringify({
        type: "rich",
        title: "Open day",
        provider_name: "Example Media",
        width: 800,
        height: 450,
        html: '<iframe src="https://media.example.org/embed/9"></iframe>'
      })
    );
  }
  return new Response("not found", { status: 404 });
}

function mockNetwork() {
  requests.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubEnv("FLAGSTAGE_OEMBED_API_BASE", "");
  vi.stubEnv("FLAGSTAGE_ALLOW_PRIVATE_FETCH", "1");
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    return serve(url);
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const page = (body: string) =>
  `<!doctype html><html><head><title>Page</title></head><body><main>${body}</main></body></html>`;

const embedsOn = JSON.stringify({ version: 1, plugins: { embeds: { enabled: true } } });

type Files = Record<string, string>;

async function publish(
  store: CountingBlobStore,
  id: string,
  files: Files,
  parent?: { manifest: SourceManifest; prefix: string }
) {
  const prefix = snapshotPrefix(SITE, id);
  const committed = await commitSourceTree(store, {
    siteId: SITE,
    storagePrefix: prefix,
    parent: parent?.manifest ?? null,
    files: new Map(Object.entries(files).map(([path, body]) => [path, encoder.encode(body)]))
  });
  const built = await materializeOutput({
    store,
    siteId: SITE,
    storagePrefix: prefix,
    previousStoragePrefix: parent?.prefix ?? null
  });
  const manifest = await readOutputManifest(store, prefix);
  if (!manifest) throw new Error("No output manifest.");
  const read = async (key: string) => {
    const object = await store.get(outputObjectKey(prefix, manifest, key));
    return object ? object.body : null;
  };
  const text = async (key: string) => decoder.decode((await read(key)) ?? new Uint8Array());
  return { built, manifest, prefix, source: committed.manifest, read, text };
}

describe("publish resolves embeds through oEmbed", () => {
  it("turns directives into facades with local thumbnails, and a failure into a plain link", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "a", {
      [PLUGINS_PATH]: embedsOn,
      "index.html": page(
        `<!--#embed url="${YOUTUBE}" --><!--#embed url="${MEDIA_PAGE}" title="Our open day" -->`
      ),
      "visit/index.html": page(
        `<p>Hi</p><!--#embed url="${YOUTUBE}" /--><!--#embed url="${BROKEN}" title="Old clip" -->`
      )
    });
    const home = await out.text("index.html");
    expect(home.match(/data-embed="facade"/g)).toHaveLength(2);
    expect(home).toContain(
      'data-src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?feature=oembed"'
    );
    expect(home).toContain('data-src="https://media.example.org/embed/9"');
    expect(home).toContain("Our open day");
    expect(home).toMatch(/<img class="fs-embed-thumb" src="\/assets\/embed\/[0-9a-f]{16}\.png"/);
    expect(home).toContain("data-flagstage-embed-style");
    expect(home).not.toContain("<iframe");
    expect(home).not.toContain("i.ytimg.example");

    const visit = await out.text("visit/index.html");
    expect(visit).toContain('data-embed="link"');
    expect(visit).toContain(
      '<a class="fs-embed-link" href="https://broken.example.org/v/1">Old clip</a>'
    );

    const thumbs = Object.keys(out.manifest.files).filter((key) => key.startsWith("assets/embed/"));
    expect(thumbs).toHaveLength(1);
    expect(await out.read(thumbs[0] ?? "")).toEqual(PNG);
    expect(await store.get(embedCacheKey(SITE))).not.toBeNull();

    expect(requests.filter((url) => url === YOUTUBE)).toEqual([]);
    expect(requests.filter((url) => url.includes("/oembed")).length).toBeGreaterThanOrEqual(2);
    expect(requests.some((url) => url.startsWith("https://i.ytimg.example"))).toBe(true);
  });

  it("asks nothing on the next publish, and an edit to another page keeps the embeds and their thumbnails", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const files: Files = {
      [PLUGINS_PATH]: embedsOn,
      "index.html": page(`<!--#embed url="${YOUTUBE}" -->`),
      "about/index.html": page("<p>About</p>")
    };
    const first = await publish(store, "a", files);
    const home = await first.text("index.html");
    const thumbs = Object.keys(first.manifest.files).filter((key) =>
      key.startsWith("assets/embed/")
    );
    expect(thumbs).toHaveLength(1);

    requests.length = 0;
    const second = await publish(
      store,
      "b",
      { ...files, "about/index.html": page("<p>About us</p>") },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(second.built.incremental).toBe(true);
    expect(requests).toEqual([]);
    expect(await second.text("index.html")).toBe(home);
    expect(
      Object.keys(second.manifest.files).filter((key) => key.startsWith("assets/embed/"))
    ).toEqual(thumbs);

    const third = await publish(
      store,
      "c",
      { ...files, "index.html": page(`<p>New</p><!--#embed url="${YOUTUBE}" -->`) },
      { manifest: second.source, prefix: second.prefix }
    );
    expect(third.built.incremental).toBe(true);
    expect(requests).toEqual([]);
    expect(await third.text("index.html")).toContain('data-embed="facade"');
    expect(
      Object.keys(third.manifest.files).filter((key) => key.startsWith("assets/embed/"))
    ).toEqual(thumbs);
  });

  it("re-resolves a link that failed once the Embeds settings change and the site is built again", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const files: Files = {
      [PLUGINS_PATH]: embedsOn,
      "index.html": page(`<!--#embed url="${MEDIA_PAGE}" -->`)
    };
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    const first = await publish(store, "a", files);
    expect(await first.text("index.html")).toContain('data-embed="link"');

    mockNetwork();
    const second = await publish(
      store,
      "b",
      {
        ...files,
        [PLUGINS_PATH]: JSON.stringify({
          version: 1,
          plugins: { embeds: { enabled: true, settings: { facade: false } } }
        })
      },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(second.built.incremental).toBe(false);
    expect(await second.text("index.html")).toContain('data-embed="facade"');
  });

  it("resolves an embed that lives in a shared include fragment, on every page that includes it", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "a", {
      [PLUGINS_PATH]: embedsOn,
      "_inc/footer.html": `<footer><!--#embed url="${YOUTUBE}" --></footer>`,
      "index.html": page('<!--#include virtual="/_inc/footer.html" -->'),
      "about/index.html": page('<p>About</p><!--#include virtual="/_inc/footer.html" -->')
    });
    for (const path of ["index.html", "about/index.html"]) {
      const html = await out.text(path);
      expect(html).toContain('<footer><div class="fs-embed" data-embed="facade"');
      expect(html).not.toContain("<!--#include");
    }
    expect(requests.filter((url) => url.includes("/oembed"))).toHaveLength(1);
  });

  it("does nothing for a site that has not turned Embeds on, and asks nobody", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "a", {
      "index.html": page(`<!--#embed url="${YOUTUBE}" -->`)
    });
    expect(requests).toEqual([]);
    expect(await out.text("index.html")).toContain("<!--#embed");
    expect(await store.get(embedCacheKey(SITE))).toBeNull();
  });

  it("keeps a service the site did not allow as a plain link and asks nobody about it", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "a", {
      [PLUGINS_PATH]: JSON.stringify({
        version: 1,
        plugins: { embeds: { enabled: true, settings: { providers: ["vimeo"] } } }
      }),
      "index.html": page(`<!--#embed url="${YOUTUBE}" title="Tour" -->`)
    });
    expect(requests).toEqual([]);
    expect(await out.text("index.html")).toContain(
      `<a class="fs-embed-link" href="${YOUTUBE}">Tour</a>`
    );
  });
});

describe("embeds the first publish could not finish", () => {
  const clip = (index: number) => `https://vimeo.com/${1_000_000 + index}`;
  const facades = (html: string) => html.match(/data-embed="facade"/g)?.length ?? 0;

  it("finishes the embeds past the lookup limit on a later publish, without an edit to their pages", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const count = MAX_EMBED_LOOKUPS + 5;
    const clips = Array.from({ length: count }, (_item, index) => `clip/${index}/index.html`);
    const files: Files = {
      [PLUGINS_PATH]: embedsOn,
      "about/index.html": page("<p>About</p>"),
      ...Object.fromEntries(
        clips.map((path, index) => [path, page(`<!--#embed url="${clip(index)}" -->`)])
      )
    };
    const first = await publish(store, "a", files);
    const states = await Promise.all(clips.map((path) => first.text(path)));
    expect(states.reduce((total, html) => total + facades(html), 0)).toBe(MAX_EMBED_LOOKUPS);
    expect(states.filter((html) => html.includes('data-embed="link"'))).toHaveLength(5);

    requests.length = 0;
    const second = await publish(
      store,
      "b",
      { ...files, "about/index.html": page("<p>About us</p>") },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(second.built.incremental).toBe(true);
    expect(requests.filter((url) => url.includes("/api/oembed"))).toHaveLength(5);
    const later = await Promise.all(clips.map((path) => second.text(path)));
    expect(later.every((html) => facades(html) === 1)).toBe(true);
    expect(second.built.diff.changed.filter((key) => key.startsWith("clip/"))).toHaveLength(5);

    requests.length = 0;
    const third = await publish(
      store,
      "c",
      { ...files, "about/index.html": page("<p>About them</p>") },
      { manifest: second.source, prefix: second.prefix }
    );
    expect(requests).toEqual([]);
    expect(third.built.incremental).toBe(true);
    expect(third.built.diff.changed).toEqual(["about/index.html"]);
  });

  it("keeps the links of the live snapshot for the next build from it when a draft that finished them is discarded", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const count = MAX_EMBED_LOOKUPS + 5;
    const clips = Array.from({ length: count }, (_item, index) => `clip/${index}/index.html`);
    const files: Files = {
      [PLUGINS_PATH]: embedsOn,
      "about/index.html": page("<p>About</p>"),
      ...Object.fromEntries(
        clips.map((path, index) => [path, page(`<!--#embed url="${clip(index)}" -->`)])
      )
    };
    const live = await publish(store, "live", files);
    const left = (await Promise.all(clips.map((path) => live.text(path)))).filter(
      (html) => facades(html) === 0
    );
    expect(left).toHaveLength(5);

    const discarded = await publish(
      store,
      "draft-1",
      { ...files, "about/index.html": page("<p>First draft</p>") },
      { manifest: live.source, prefix: live.prefix }
    );
    expect(discarded.built.incremental).toBe(true);
    const finished = await Promise.all(clips.map((path) => discarded.text(path)));
    expect(finished.every((html) => facades(html) === 1)).toBe(true);

    const draft = await publish(
      store,
      "draft-2",
      { ...files, "about/index.html": page("<p>Second draft</p>") },
      { manifest: live.source, prefix: live.prefix }
    );
    expect(draft.built.incremental).toBe(true);
    const again = await Promise.all(clips.map((path) => draft.text(path)));
    expect(again.every((html) => facades(html) === 1)).toBe(true);
    expect(draft.built.diff.changed.filter((key) => key.startsWith("clip/"))).toHaveLength(5);
  });

  it("tries a link card again a day after it failed, without an edit to its page", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const files: Files = {
      [PLUGINS_PATH]: embedsOn,
      "about/index.html": page("<p>About</p>"),
      "watch/index.html": page(`<!--#embed url="${YOUTUBE}" -->`)
    };
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    const first = await publish(store, "a", files);
    expect(await first.text("watch/index.html")).toContain('data-embed="link"');

    mockNetwork();
    const soon = await publish(
      store,
      "b",
      { ...files, "about/index.html": page("<p>About us</p>") },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(soon.built.incremental).toBe(true);
    expect(requests).toEqual([]);
    expect(await soon.text("watch/index.html")).toContain('data-embed="link"');

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + EMBED_RETRY_AFTER_MS + 60_000);
    const next = await publish(
      store,
      "c",
      { ...files, "about/index.html": page("<p>About them</p>") },
      { manifest: soon.source, prefix: soon.prefix }
    );
    expect(next.built.incremental).toBe(true);
    expect(requests.filter((url) => url.includes("/oembed"))).toHaveLength(1);
    expect(await next.text("watch/index.html")).toContain('data-embed="facade"');
  });

  it("uses the title from oEmbed over an iframe's generic title, and keeps a title the author wrote", async () => {
    mockNetwork();
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "a", {
      [PLUGINS_PATH]: embedsOn,
      "index.html": page(`<!--#embed url="${YOUTUBE}" title="YouTube video player" -->`),
      "open/index.html": page(`<!--#embed url="${YOUTUBE}" title="Our open day" -->`)
    });
    const home = await out.text("index.html");
    expect(home).toContain('<span class="fs-embed-title">Venue tour</span>');
    expect(home).toContain('data-title="Venue tour"');
    expect(home).not.toContain("YouTube video player");
    expect(await out.text("open/index.html")).toContain('data-title="Our open day"');
  });
});
