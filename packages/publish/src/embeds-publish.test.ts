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
