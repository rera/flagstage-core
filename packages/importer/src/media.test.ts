import { describe, expect, it } from "vitest";

import { contentTypeForKey } from "@flagstage/storage";

import { isActiveContent } from "./asset-download";
import { MediaDownloads, hostedPath, mediaClass, type MediaOptions } from "./media";
import { PublicFetchTooLarge } from "./public-fetch";
import type { Fetched } from "./types";

function png(width: number, height: number, tag = 0, size = 34): Uint8Array {
  const out = new Uint8Array(Math.max(size, 34));
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(out.buffer).setUint32(16, width);
  new DataView(out.buffer).setUint32(20, height);
  out[33] = tag;
  return out;
}

type Answer = { body: Uint8Array; type: string; status?: number };

function network(answers: Record<string, Answer>) {
  const requests: string[] = [];
  const fetchPage = async (url: string): Promise<Fetched | null> => {
    requests.push(url);
    const hit = answers[url];
    if (!hit) return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
    return { status: hit.status ?? 200, body: hit.body, contentType: hit.type };
  };
  return { requests, fetchPage };
}

function session(answers: Record<string, Answer>, options: Partial<MediaOptions> = {}) {
  const net = network(answers);
  const media = new MediaDownloads({
    sourceUrl: "https://www.example.com/",
    fetchPage: net.fetchPage,
    maxAssets: 100,
    ...options
  });
  return { media, net };
}

describe("content types", () => {
  it.each([
    ["image/png", "image"],
    ["image/jpeg; charset=binary", "image"],
    ["IMAGE/WEBP", "image"],
    ["font/woff2", "font"],
    ["application/font-woff", "font"],
    ["application/vnd.ms-fontobject", "font"],
    ["video/mp4", "av"],
    ["audio/mpeg", "av"]
  ])("accepts %s", (type, kind) => {
    expect(mediaClass(type)).toBe(kind);
  });

  it.each([
    "image/svg+xml",
    "text/html",
    "text/css",
    "application/pdf",
    "application/javascript",
    "application/octet-stream",
    "binary/octet-stream",
    ""
  ])("does not accept %s", (type) => {
    expect(mediaClass(type)).toBeNull();
  });
});

describe("hosted paths", () => {
  it("keeps the name a file already has when it matches its type", () => {
    expect(hostedPath("https://cdn.example.net/a/photo.jpeg", "image/jpeg")).toMatch(
      /^assets\/hosted\/[0-9a-f]{64}\/photo\.jpeg$/
    );
    expect(hostedPath("https://cdn.example.net/a/photo.png", "image/png; x=y")).toMatch(
      /\/photo\.png$/
    );
  });

  it("gives an address with no extension the extension of its type", () => {
    const signed = "https://lh7.example.com/sitesv-images-rt/AF1QipN_x-9=w1280";
    expect(hostedPath(signed, "image/webp")).toMatch(/\/AF1QipN_x-9-w1280\.webp$/);
    expect(hostedPath(signed, "image/jpeg")).toMatch(/\.jpg$/);
    expect(hostedPath("https://cdn.example.net/clip", "video/mp4")).toMatch(/\/clip\.mp4$/);
    expect(hostedPath("https://cdn.example.net/f/inter", "font/woff2")).toMatch(/\/inter\.woff2$/);
  });

  it("does not keep an extension that does not match the type", () => {
    expect(hostedPath("https://cdn.example.net/img.php", "image/gif")).toMatch(/\/img\.gif$/);
    expect(hostedPath("https://cdn.example.net/photo.png", "image/webp")).toMatch(/\/photo\.webp$/);
  });

  it("does not let an address choose how a file of an unlisted media type is served", () => {
    expect(hostedPath("https://cdn.example.net/evil.html", "image/x-custom")).toMatch(
      /\/evil\.custom$/
    );
    expect(hostedPath("https://cdn.example.net/evil.html", "image/avif+odd")).toMatch(/\.avif$/);
    expect(
      hostedPath("https://cdn.example.net/evil.html", "video/vnd.some-long-vendor-name")
    ).toMatch(/\.bin$/);
  });

  it.each([
    "image/html",
    "image/svg",
    "image/x-svg+xml",
    "image/svg+xml, image/png",
    "video/xml",
    "audio/js",
    "font/htm"
  ])("does not let a %s response become a page, an SVG, XML, or script on the site", (type) => {
    const path = hostedPath("https://cdn.example.net/evil", type);
    expect(path).toMatch(/\/evil\.bin$/);
    expect(isActiveContent(contentTypeForKey(path))).toBe(false);
  });

  it("does not keep an address's own active extension when the type does not name one", () => {
    expect(hostedPath("https://files.example.net/page.html", "text/plain")).toMatch(
      /\/page\.html\.bin$/
    );
    expect(hostedPath("https://files.example.net/logo.svg", "application/octet-stream")).toMatch(
      /\/logo\.svg\.bin$/
    );
    expect(hostedPath("https://files.example.net/guide.pdf", "application/pdf")).toMatch(
      /\/guide\.pdf$/
    );
  });

  it("keeps a stable name, and shortens a very long one", () => {
    const long = `https://lh7.example.com/p/${"A".repeat(300)}=w1280`;
    expect(hostedPath(long, "image/png")).toBe(hostedPath(long, "image/png"));
    const name = hostedPath(long, "image/png").split("/").pop() ?? "";
    expect(name.length).toBeLessThanOrEqual(84);
    expect(name).toMatch(/\.png$/);
  });

  it("names the file as before when no type is given", () => {
    expect(hostedPath("https://cdn.example.net/photos/a%20b.png?v=2")).toMatch(
      /^assets\/hosted\/[0-9a-f]{64}\/a-b\.png$/
    );
  });
});

describe("which references are copied", () => {
  const { media } = session({}, { skipHosts: ["Skip.Example.org"] });

  it("takes an address on any other host, with or without a scheme", () => {
    expect(media.address("https://img.example.org/a.png?x=1")?.key).toBe(
      "https://img.example.org/a.png?x=1"
    );
    expect(media.address("//img.example.org/a.png")?.key).toBe("https://img.example.org/a.png");
  });

  it("splits off the fragment", () => {
    expect(media.address("https://img.example.org/a.png#top")).toEqual({
      key: "https://img.example.org/a.png",
      fragment: "#top"
    });
  });

  it("skips what is not a file on the web", () => {
    for (const raw of [
      "",
      "data:image/png;base64,AAAA",
      "blob:https://img.example.org/1",
      "javascript:void(0)",
      "mailto:a@example.com",
      "#top",
      "images/a.png",
      "../a.png",
      "https://img.example.org/"
    ]) {
      expect(media.address(raw), raw).toBeNull();
    }
  });

  it("skips a skipped host, matching its name exactly", () => {
    expect(media.address("https://skip.example.org/a.png")).toBeNull();
    expect(media.address("https://cdn.skip.example.org/a.png")).not.toBeNull();
  });

  it("leaves the imported site's own files with an extension to the crawl", () => {
    expect(media.address("https://www.example.com/img/a.png")).toBeNull();
    expect(media.address("/img/a.png")).toBeNull();
  });

  it("takes an address on the imported site with no extension", () => {
    expect(media.address("https://www.example.com/_image?id=7")?.key).toBe(
      "https://www.example.com/_image?id=7"
    );
    expect(media.address("/_image?id=7")?.key).toBe("https://www.example.com/_image?id=7");
  });
});

describe("downloads", () => {
  const A = "https://img.example.org/a";
  const B = "https://img.example.org/b";

  it("keeps an image, a font, a video, and an audio file, and names them by type", async () => {
    const { media } = session({
      [A]: { body: png(10, 10), type: "image/png" },
      [B]: { body: new Uint8Array([1, 2, 3]), type: "font/woff2" },
      "https://img.example.org/c": { body: new Uint8Array([4]), type: "video/mp4" },
      "https://img.example.org/d": { body: new Uint8Array([5]), type: "audio/mpeg" }
    });
    const files = await Promise.all(
      ["a", "b", "c", "d"].map((name) => media.request(`https://img.example.org/${name}`))
    );
    expect(files.map((file) => (file.ok ? file.file.path.split("/").pop() : null))).toEqual([
      "a.png",
      "b.woff2",
      "c.mp4",
      "d.mp3"
    ]);
  });

  it.each([
    ["text/html; charset=utf-8", "<p>hi</p>"],
    ["application/pdf", "%PDF"],
    ["application/javascript", "alert(1)"],
    ["", "xx"]
  ])("refuses a response whose type is %s, and reports it", async (type, body) => {
    const { media } = session({ [A]: { body: new TextEncoder().encode(body), type } });
    const out = await media.request(A);
    expect(out).toMatchObject({ ok: false, report: true });
  });

  it.each([
    ["image/svg+xml", "<svg/>"],
    ["application/octet-stream", "xx"],
    ["binary/octet-stream", "xx"]
  ])(
    "refuses a response whose type is %s without reporting it, because it still loads from its host",
    async (type, body) => {
      const { media } = session({ [A]: { body: new TextEncoder().encode(body), type } });
      expect(await media.request(A)).toMatchObject({ ok: false, report: false });
    }
  );

  it("keeps a font served as application/octet-stream from a host the site names", async () => {
    const { media } = session(
      { [A]: { body: new Uint8Array([1, 2]), type: "application/octet-stream" } },
      { hosts: ["img.example.org"] }
    );
    expect(await media.request(A)).toMatchObject({ ok: true });
  });

  it("goes by the type the server sent, not the name in the address", async () => {
    const { media } = session({
      "https://img.example.org/photo.png": {
        body: new TextEncoder().encode("<p>"),
        type: "text/html"
      }
    });
    expect(await media.request("https://img.example.org/photo.png")).toMatchObject({ ok: false });
  });

  it("reports a failed download and one that threw", async () => {
    const { media } = session({ [A]: { body: new Uint8Array(), type: "image/png", status: 500 } });
    expect(await media.request(A)).toMatchObject({ ok: false, report: true });
    const thrower = new MediaDownloads({
      fetchPage: async () => {
        throw new Error("boom");
      },
      maxAssets: 5
    });
    expect(await thrower.request(A)).toMatchObject({ ok: false, report: true });
  });

  it("downloads an address once however often it is asked for", async () => {
    const { media, net } = session({ [A]: { body: png(10, 10), type: "image/png" } });
    await Promise.all([media.request(A), media.request(A), media.request(A)]);
    expect(net.requests).toEqual([A]);
  });

  it("starts the downloads for a scanned page without anyone waiting", async () => {
    const { media, net } = session({
      [A]: { body: png(10, 10), type: "image/png" },
      [B]: { body: png(11, 11), type: "image/png" }
    });
    media.scan(
      `<img src="${A}"><img data-src="${B}"><a href="https://img.example.org/link">x</a>`,
      "html"
    );
    media.scan(`.x{background:url(${B})}`, "css");
    await media.request(A);
    await media.request(B);
    expect(net.requests.sort()).toEqual([A, B]);
  });

  it("skips a tracking pixel and does not report it", async () => {
    const { media } = session({ [A]: { body: png(1, 1), type: "image/png" } });
    expect(await media.request(A)).toMatchObject({ ok: false, report: false });
  });

  it("classes an address on the imported site by its response and says nothing about a page", async () => {
    const photo = "https://www.example.com/_image?id=7";
    const page = "https://www.example.com/about";
    const { media } = session({
      [photo]: { body: png(30, 20), type: "image/jpeg" },
      [page]: { body: new TextEncoder().encode("<p>"), type: "text/html" }
    });
    const stored = await media.request(photo);
    expect(stored.ok && stored.file.path).toMatch(/\/_image\.jpg$/);
    expect(await media.request(page)).toMatchObject({ ok: false, report: false });
  });
});

describe("limits", () => {
  const url = (name: string) => `https://img.example.org/${name}`;

  it("stops at the asset cap", async () => {
    const { media, net } = session(
      {
        [url("a")]: { body: png(10, 10, 1), type: "image/png" },
        [url("b")]: { body: png(10, 10, 2), type: "image/png" },
        [url("c")]: { body: png(10, 10, 3), type: "image/png" }
      },
      { maxAssets: 2 }
    );
    const out = await Promise.all(["a", "b", "c"].map((name) => media.request(url(name))));
    expect(out.map((item) => item.ok)).toEqual([true, true, false]);
    expect(net.requests).toHaveLength(2);
  });

  it("refuses an image or font over the file limit, and gives video and audio more room", async () => {
    const { media } = session(
      {
        [url("img")]: { body: png(10, 10, 0, 200), type: "image/png" },
        [url("font")]: { body: new Uint8Array(200), type: "font/woff2" },
        [url("vid")]: { body: new Uint8Array(500), type: "video/mp4" },
        [url("big-vid")]: { body: new Uint8Array(2000), type: "video/mp4" }
      },
      { maxFileBytes: 100, maxMediaBytes: 1000 }
    );
    const out = await Promise.all(
      ["img", "font", "vid", "big-vid"].map((name) => media.request(url(name)))
    );
    expect(out.map((item) => item.ok)).toEqual([false, false, true, false]);
  });

  it("stops when the files together pass the total limit", async () => {
    const { media } = session(
      {
        [url("a")]: { body: png(10, 10, 1, 60), type: "image/png" },
        [url("b")]: { body: png(10, 10, 2, 60), type: "image/png" },
        [url("c")]: { body: png(10, 10, 3, 60), type: "image/png" }
      },
      { maxTotalBytes: 130 }
    );
    const out = [];
    for (const name of ["a", "b", "c"]) out.push(await media.request(url(name)));
    expect(out.map((item) => item.ok)).toEqual([true, true, false]);
    expect(out[2]).toMatchObject({ ok: false, report: true });
  });

  it("downloads nothing more once a file did not fit in the total", async () => {
    const { media, net } = session(
      {
        [url("a")]: { body: new Uint8Array(100), type: "video/mp4" },
        [url("b")]: { body: new Uint8Array(100), type: "video/mp4" },
        [url("c")]: { body: new Uint8Array(100), type: "video/mp4" },
        [url("d")]: { body: new Uint8Array(100), type: "video/mp4" }
      },
      { maxTotalBytes: 150, concurrency: 1 }
    );
    const out = [];
    for (const name of ["a", "b", "c", "d"]) out.push(await media.request(url(name)));
    expect(out.map((item) => item.ok)).toEqual([true, false, false, false]);
    expect(out[3]).toMatchObject({
      ok: false,
      report: true,
      reason: expect.stringMatching(/limit/)
    });
    expect(net.requests).toEqual([url("a"), url("b")]);
  });
});

describe("limits and cancelling", () => {
  const A = "https://img.example.org/a";
  const B = "https://img.example.org/b";

  it("hands the fetch a limit for each response type, before the body is read", async () => {
    let limit: ((contentType: string) => number) | undefined;
    const media = new MediaDownloads({
      fetchPage: async (_url, request) => {
        limit = request?.maxBytes;
        return null;
      },
      maxAssets: 5,
      maxFileBytes: 100,
      maxMediaBytes: 1000
    });
    await media.request(A);
    expect(limit?.("image/png")).toBe(100);
    expect(limit?.("font/woff2")).toBe(100);
    expect(limit?.("text/html")).toBe(100);
    expect(limit?.("video/mp4")).toBe(1000);
    expect(limit?.("audio/mpeg")).toBe(1000);
  });

  it("names the limit when the fetch refuses a body for its size", async () => {
    const media = new MediaDownloads({
      fetchPage: async () => {
        throw new PublicFetchTooLarge(32 * 1024 * 1024);
      },
      maxAssets: 5
    });
    expect(await media.request(A)).toEqual({
      ok: false,
      reason: "The file is larger than the 32 MB limit.",
      report: true
    });
  });

  it("aborts what is in flight and starts nothing more once closed", async () => {
    const started: string[] = [];
    const signals: AbortSignal[] = [];
    const media = new MediaDownloads({
      concurrency: 1,
      maxAssets: 5,
      fetchPage: (url, request) => {
        started.push(url);
        if (request?.signal) signals.push(request.signal);
        return new Promise((_resolve, reject) => {
          request?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
    });
    const first = media.request(A);
    const second = media.request(B);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([A]);
    media.close();
    expect(signals[0]?.aborted).toBe(true);
    expect(await first).toMatchObject({ ok: false });
    expect(await second).toMatchObject({ ok: false });
    expect(started).toEqual([A]);
    expect(await media.request("https://img.example.org/c")).toMatchObject({ ok: false });
    expect(started).toEqual([A]);
  });
});
