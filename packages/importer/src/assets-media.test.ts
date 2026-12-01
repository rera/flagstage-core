import { describe, expect, it } from "vitest";

import { ASSET_MAP_PATH, parseAssetMap } from "@flagstage/plugins";
import { contentTypeForKey } from "@flagstage/storage";

import { hostedPath, rehostAssets } from "./assets";
import { defaultMediaFetch } from "./fetch-page";
import { MediaDownloads } from "./media";
import { publicFetch } from "./public-fetch";
import type { CapturedFile, Fetched, ImportResult } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();

function png(width: number, height: number, tag = 0): Uint8Array {
  const out = new Uint8Array(34);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(out.buffer).setUint32(16, width);
  new DataView(out.buffer).setUint32(20, height);
  out[33] = tag;
  return out;
}

const text = (path: string, body: string, contentType = "text/html"): CapturedFile => ({
  path,
  body: enc.encode(body),
  contentType
});

function result(pages: CapturedFile[], assets: CapturedFile[] = []): ImportResult {
  return {
    pages,
    assets,
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: assets.length }
  };
}

type Answer = { body: Uint8Array | string; type: string; status?: number };

function network(answers: Record<string, Answer>) {
  const requests: string[] = [];
  const fetchPage = async (url: string): Promise<Fetched | null> => {
    requests.push(url);
    const hit = answers[url];
    if (!hit) return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
    return {
      status: hit.status ?? 200,
      body: typeof hit.body === "string" ? enc.encode(hit.body) : hit.body,
      contentType: hit.type
    };
  };
  return { requests, fetchPage };
}

const body = (out: ImportResult, path: string) => {
  const file = [...out.pages, ...out.assets].find((item) => item.path === path);
  return file ? dec.decode(file.body) : "";
};

const M = (name: string) => `https://media.example.org/${name}`;
const image = (tag = 0, size = 10): Answer => ({ body: png(size, size, tag), type: "image/png" });

describe("media from any host", () => {
  it("copies what every media context loads and nothing a page only links to", async () => {
    const names = [
      "img",
      "set1",
      "set2",
      "pic",
      "lazy",
      "lazyset",
      "orig",
      "poster",
      "audio",
      "style",
      "block",
      "og",
      "tw",
      "icon",
      "touch"
    ];
    const answers: Record<string, Answer> = {};
    names.forEach((name, index) => (answers[M(name)] = image(index, 10 + index)));
    answers[M("clip")] = { body: new Uint8Array([1, 2, 3]), type: "video/mp4" };
    answers[M("sound")] = { body: new Uint8Array([4, 5, 6]), type: "audio/mpeg" };
    const net = network(answers);
    const page = [
      `<html><head>`,
      `<meta property="og:image" content="${M("og")}"><meta name="twitter:image" content="${M("tw")}">`,
      `<link rel="icon" href="${M("icon")}"><link rel="apple-touch-icon" href="${M("touch")}">`,
      `<link rel="stylesheet" href="https://styles.example.org/site.css">`,
      `<style>.hero{background:url(${M("block")})}</style></head><body>`,
      `<img src="${M("img")}" srcset="${M("set1")} 1x, ${M("set2")} 2x">`,
      `<picture><source srcset="${M("pic")} 480w"><img src="${M("img")}"></picture>`,
      `<img data-src="${M("lazy")}" data-srcset="${M("lazyset")} 1x" data-original="${M("orig")}">`,
      `<video src="${M("clip")}" poster="${M("poster")}"></video>`,
      `<audio><source src="${M("sound")}"></audio><audio src="${M("audio")}"></audio>`,
      `<div style="background:url(&quot;${M("style")}&quot;)"></div>`,
      `<a href="https://elsewhere.example.org/page">link</a><a href="${M("not-media")}">x</a>`,
      `<iframe src="https://frame.example.org/embed"></iframe><script src="https://scripts.example.org/a.js"></script>`,
      `</body></html>`
    ].join("");
    const out = await rehostAssets(result([text("index.html", page)]), {
      sourceUrl: "https://www.example.com/",
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    const expected = [...names.map(M), M("clip"), M("sound")].sort();
    expect(net.requests.sort()).toEqual(expected);
    const html = body(out.result, "index.html");
    const stripped = html
      .replace(M("not-media"), "")
      .replace("https://elsewhere.example.org/page", "")
      .replace("https://frame.example.org/embed", "")
      .replace("https://scripts.example.org/a.js", "")
      .replace("https://styles.example.org/site.css", "");
    expect(stripped).not.toContain("example.org");
    expect(html).toContain(`<a href="${M("not-media")}">`);
    expect(html).toContain(`<link rel="stylesheet" href="https://styles.example.org/site.css">`);
    expect(out.result.report.missingAssets).toEqual([]);
    const map = parseAssetMap(body(out.result, ASSET_MAP_PATH));
    expect(map.urls[M("clip")]).toBe(`/${hostedPath(M("clip"), "video/mp4")}`);
    expect(out.result.assets.every((file) => file.path.startsWith("assets/hosted/"))).toBe(true);
  });

  it("copies an image whose address has no extension and gives it one", async () => {
    const signed = "https://lh7.example.com/sitesv-images-rt/AF1QipN_x-9=w1280";
    const net = network({ [signed]: { body: png(1280, 720), type: "image/webp" } });
    const page = `<img src="${signed}" srcset="${signed} 1280w">`;
    const out = await rehostAssets(result([text("index.html", page)]), {
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    const path = hostedPath(signed, "image/webp");
    expect(path).toMatch(/^assets\/hosted\/[0-9a-f]{64}\/AF1QipN_x-9-w1280\.webp$/);
    expect(body(out.result, "index.html")).toBe(`<img src="/${path}" srcset="/${path} 1280w">`);
    expect(out.result.assets.map((file) => file.path)).toEqual([path]);
    expect(parseAssetMap(body(out.result, ASSET_MAP_PATH)).urls[signed]).toBe(`/${path}`);
    expect(net.requests).toEqual([signed]);
  });

  it("fetches the address a numeric entity spells, not the part before it", async () => {
    const signed = "https://media.example.org/img?id=1&sig=abc";
    const net = network({ [signed]: image(1) });
    const out = await rehostAssets(
      result([text("index.html", `<img src="https://media.example.org/img?id=1&#38;sig=abc">`)]),
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 100 }
    );
    expect(net.requests).toEqual([signed]);
    expect(body(out.result, "index.html")).toBe(`<img src="/${hostedPath(signed, "image/png")}">`);
  });

  it("rewrites every srcset entry and data attribute, and keeps the rest of the attribute", async () => {
    const net = network({ [M("a.png")]: image(1), [M("b.png")]: image(2), [M("c.png")]: image(3) });
    const page = `<img srcset="${M("a.png")} 480w,${M("b.png")} 960w, https://down.example.net/c.png 2x" data-srcset='${M("c.png")}  1x' data-src=${M("a.png")}>`;
    const out = await rehostAssets(result([text("p/index.html", page)]), {
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    const a = `/${hostedPath(M("a.png"), "image/png")}`;
    const b = `/${hostedPath(M("b.png"), "image/png")}`;
    const c = `/${hostedPath(M("c.png"), "image/png")}`;
    expect(body(out.result, "p/index.html")).toBe(
      `<img srcset="${a} 480w,${b} 960w, https://down.example.net/c.png 2x" data-srcset='${c}  1x' data-src=${a}>`
    );
    expect(out.result.report.missingAssets).toEqual(["https://down.example.net/c.png"]);
  });

  it("copies fonts and images that a stylesheet names, and rewrites the stylesheet", async () => {
    const net = network({
      [M("inter.woff2")]: { body: new Uint8Array([1, 2, 3]), type: "font/woff2" },
      [M("bg")]: image(1)
    });
    const css = `@import url("https://fonts.example.org/css?family=Inter");@font-face{src:url(${M("inter.woff2")}) format("woff2")}.x{background:url('${M("bg")}')}`;
    const out = await rehostAssets(
      result([text("index.html", "<p>x</p>")], [text("css/site.css", css, "text/css")]),
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 100 }
    );
    expect(body(out.result, "css/site.css")).toBe(
      `@import url("https://fonts.example.org/css?family=Inter");@font-face{src:url(/${hostedPath(M("inter.woff2"), "font/woff2")}) format("woff2")}.x{background:url('/${hostedPath(M("bg"), "image/png")}')}`
    );
    expect(net.requests.sort()).toEqual([M("bg"), M("inter.woff2")]);
  });

  it("copies from a <style> block in a template and from an include", async () => {
    const net = network({ [M("bg")]: image(1), [M("logo")]: image(2) });
    const out = await rehostAssets(
      result([
        text("_templates/story.html", `<style>.a{background:url(${M("bg")})}</style>`),
        text("_inc/header.html", `<img src="${M("logo")}">`)
      ]),
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 100 }
    );
    expect(body(out.result, "_templates/story.html")).not.toContain("example.org");
    expect(body(out.result, "_inc/header.html")).not.toContain("example.org");
  });

  it("keeps only responses whose Content-Type is media, and reports the rest", async () => {
    const net = network({
      [M("page")]: { body: "<html></html>", type: "text/html" },
      [M("vector.svg")]: { body: "<svg/>", type: "image/svg+xml" },
      [M("doc.png")]: { body: "%PDF-1.4", type: "application/pdf" },
      [M("none.png")]: { body: png(8, 8), type: "" },
      [M("ok.png")]: image(1)
    });
    const page = [
      `<img src="${M("page")}">`,
      `<img src="${M("vector.svg")}">`,
      `<img src="${M("doc.png")}">`,
      `<img src="${M("none.png")}">`,
      `<img src="${M("ok.png")}">`
    ].join("");
    const out = await rehostAssets(result([text("index.html", page)]), {
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    expect(out.result.assets.map((file) => file.path)).toEqual([
      hostedPath(M("ok.png"), "image/png")
    ]);
    expect(out.result.report.missingAssets.sort()).toEqual(
      [M("page"), M("doc.png"), M("none.png")].sort()
    );
    expect(body(out.result, "index.html")).toContain(`<img src="${M("vector.svg")}">`);
  });

  it("does not report a remote SVG or a font served as octet-stream, and leaves their addresses", async () => {
    const net = network({
      [M("vector.svg")]: { body: "<svg/>", type: "image/svg+xml" },
      [M("face.woff2")]: { body: "wOF2", type: "application/octet-stream" }
    });
    const page = `<img src="${M("vector.svg")}"><style>@font-face{src:url(${M("face.woff2")})}</style>`;
    const out = await rehostAssets(result([text("index.html", page)]), {
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    expect(out.result.report.missingAssets).toEqual([]);
    expect(out.result.assets).toEqual([]);
    expect(body(out.result, "index.html")).toBe(page);
  });

  it("copies preloaded images and fonts, image-set entries, and the icons in feeds and manifests, and points lightbox links at the copy", async () => {
    const net = network({
      [M("hero.png")]: image(1, 20),
      [M("hero-2x.png")]: image(2, 21),
      [M("face.woff2")]: { body: "wOF2", type: "font/woff2" },
      [M("set.png")]: image(3, 22),
      [M("big.png")]: image(4, 23),
      [M("feed-logo.png")]: image(5, 24),
      [M("app-icon.png")]: image(6, 25)
    });
    const page = [
      `<link rel="preload" as="image" href="${M("hero.png")}" imagesrcset="${M("hero-2x.png")} 2x">`,
      `<link rel="preload" as="font" href="${M("face.woff2")}" crossorigin>`,
      `<div style="background:image-set(&quot;${M("set.png")}&quot; 1x)"></div>`,
      `<a href="${M("big.png")}"><img src="${M("big.png")}"></a>`,
      `<a href="${M("never-seen.png")}">not copied</a>`
    ].join("");
    const feed = `<rss><channel><image><url>${M("feed-logo.png")}</url></image></channel></rss>`;
    const manifest = JSON.stringify({ icons: [{ src: M("app-icon.png") }] });
    const out = await rehostAssets(
      result([
        text("index.html", page),
        text("feed.xml", feed, "application/rss+xml"),
        text("site.webmanifest", manifest, "application/manifest+json")
      ]),
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 100 }
    );
    const home = body(out.result, "index.html");
    expect(home).toContain(`href="/${hostedPath(M("hero.png"), "image/png")}"`);
    expect(home).toContain(`${hostedPath(M("hero-2x.png"), "image/png")} 2x`);
    expect(home).toContain(`href="/${hostedPath(M("face.woff2"), "font/woff2")}"`);
    expect(home).toContain(`&quot;/${hostedPath(M("set.png"), "image/png")}&quot; 1x`);
    expect(home).toContain(`<a href="/${hostedPath(M("big.png"), "image/png")}"><img`);
    expect(home).toContain(`<a href="${M("never-seen.png")}">`);
    expect(net.requests).not.toContain(M("never-seen.png"));
    expect(body(out.result, "feed.xml")).toContain(
      `<url>/${hostedPath(M("feed-logo.png"), "image/png")}</url>`
    );
    expect(body(out.result, "site.webmanifest")).toContain(
      `"src":"/${hostedPath(M("app-icon.png"), "image/png")}"`
    );
    expect(out.result.report.missingAssets).toEqual([]);
  });

  it("never stores a file the site would serve as a page, whatever media type the response claims", async () => {
    const net = network({ [M("x")]: { body: "<script>alert(1)</script>", type: "image/html" } });
    const out = await rehostAssets(result([text("index.html", `<img src="${M("x")}">`)]), {
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    const paths = out.result.assets.map((file) => file.path);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/\.bin$/);
    expect(paths.map((path) => contentTypeForKey(path))).toEqual(["application/octet-stream"]);
  });

  it("leaves an address that did not download, and reports it", async () => {
    const net = network({ [M("gone.png")]: { body: "", type: "text/plain", status: 403 } });
    const out = await rehostAssets(result([text("index.html", `<img src="${M("gone.png")}">`)]), {
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    expect(body(out.result, "index.html")).toBe(`<img src="${M("gone.png")}">`);
    expect(out.result.report.missingAssets).toEqual([M("gone.png")]);
  });

  it("skips a tracking pixel without reporting it", async () => {
    const net = network({ [M("pixel.gif")]: { body: png(1, 1), type: "image/gif" } });
    const input = result([text("index.html", `<img src="${M("pixel.gif")}" width="1">`)]);
    const out = await rehostAssets(input, { hosts: [], fetchPage: net.fetchPage, maxAssets: 100 });
    expect(out.result.pages[0]).toEqual(input.pages[0]);
    expect(out.result.report.missingAssets).toEqual([]);
    expect(out.result.assets).toEqual([]);
  });
});

describe("the imported site's own host", () => {
  const origin = "https://www.example.com";

  it("classes an address with no extension by what the server sends", async () => {
    const net = network({
      [`${origin}/_image?id=7&w=640`]: { body: png(640, 480), type: "image/jpeg" },
      [`${origin}/about`]: { body: "<p>about</p>", type: "text/html" },
      [`${origin}/files/photo.png`]: image(1)
    });
    const page = [
      `<img src="${origin}/_image?id=7&amp;w=640">`,
      `<img src="${origin}/about">`,
      `<img src="${origin}/files/photo.png">`,
      `<img data-original="/_image?id=7&amp;w=640">`
    ].join("");
    const out = await rehostAssets(result([text("index.html", page)]), {
      sourceUrl: `${origin}/`,
      hosts: [],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    const stored = hostedPath(`${origin}/_image?id=7&w=640`, "image/jpeg");
    expect(stored).toMatch(/\/_image\.jpg$/);
    expect(body(out.result, "index.html")).toBe(
      [
        `<img src="/${stored}">`,
        `<img src="${origin}/about">`,
        `<img src="${origin}/files/photo.png">`,
        `<img data-original="/${stored}">`
      ].join("")
    );
    expect(net.requests.sort()).toEqual([`${origin}/_image?id=7&w=640`, `${origin}/about`].sort());
    expect(out.result.report.missingAssets).toEqual([]);
  });
});

describe("hosts a site names", () => {
  it("never copies from a skipped host, and a skip wins over a named host", async () => {
    const net = network({ [M("a.png")]: image(1), "https://keep.example.net/b.png": image(2) });
    const page = `<img src="${M("a.png")}"><img src="https://keep.example.net/b.png"><a href="https://keep.example.net/b.png">b</a>`;
    const out = await rehostAssets(result([text("index.html", page)]), {
      hosts: ["keep.example.net"],
      skipHosts: ["keep.example.net"],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    expect(net.requests).toEqual([M("a.png")]);
    expect(body(out.result, "index.html")).toContain(`<img src="https://keep.example.net/b.png">`);
    expect(out.result.report.missingAssets).toEqual([]);
  });

  it("still copies every file from a named host, links included", async () => {
    const files = "https://files.example.net";
    const net = network({
      [`${files}/guide.pdf`]: { body: "%PDF-1.4", type: "application/pdf" },
      [`${files}/pic.png`]: image(1)
    });
    const page = `<a href="${files}/guide.pdf">guide</a><img src="${files}/pic.png">`;
    const out = await rehostAssets(result([text("index.html", page)]), {
      hosts: ["files.example.net"],
      fetchPage: net.fetchPage,
      maxAssets: 100
    });
    expect(body(out.result, "index.html")).toBe(
      `<a href="/${hostedPath(`${files}/guide.pdf`)}">guide</a><img src="/${hostedPath(`${files}/pic.png`)}">`
    );
  });

  it("does not copy from a host the importer linked on purpose, unless the site names it", async () => {
    const net = network({ [M("a.png")]: image(1), "https://cdn.example.net/b.png": image(2) });
    const page = `<img src="${M("a.png")}"><img src="https://cdn.example.net/b.png">`;
    const out = await rehostAssets(
      { ...result([text("index.html", page)]), linkedHosts: ["media.example.org"] },
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 100 }
    );
    expect(net.requests).toEqual(["https://cdn.example.net/b.png"]);
    expect(body(out.result, "index.html")).toContain(`<img src="${M("a.png")}">`);

    const named = network({ [M("a.png")]: image(1) });
    await rehostAssets(
      {
        ...result([text("index.html", `<img src="${M("a.png")}">`)]),
        linkedHosts: ["media.example.org"]
      },
      { hosts: ["media.example.org"], fetchPage: named.fetchPage, maxAssets: 100 }
    );
    expect(named.requests).toEqual([M("a.png")]);
  });
});

describe("limits", () => {
  it("counts the files the importer already stored against the asset cap", async () => {
    const net = network({ [M("a.png")]: image(1), [M("b.png")]: image(2), [M("c.png")]: image(3) });
    const page = `<img src="${M("a.png")}"><img src="${M("b.png")}"><img src="${M("c.png")}">`;
    const out = await rehostAssets(
      result(
        [text("index.html", page)],
        [{ path: "x.png", body: png(1, 1), contentType: "image/png" }]
      ),
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 3 }
    );
    expect(out.result.assets).toHaveLength(3);
    expect(net.requests).toHaveLength(2);
    expect(out.result.report.missingAssets).toEqual([M("c.png")]);
  });

  it("does not store more files than the cap when the crawl already took slots", async () => {
    const net = network({ [M("a.png")]: image(1), [M("b.png")]: image(2) });
    const media = new MediaDownloads({ fetchPage: net.fetchPage, maxAssets: 10 });
    media.scan(`<img src="${M("a.png")}"><img src="${M("b.png")}">`, "html");
    const out = await rehostAssets(
      result(
        [text("index.html", `<img src="${M("a.png")}"><img src="${M("b.png")}">`)],
        [
          { path: "x.png", body: png(1, 1, 7), contentType: "image/png" },
          { path: "y.png", body: png(1, 1, 8), contentType: "image/png" }
        ]
      ),
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 3, media }
    );
    expect(out.result.assets).toHaveLength(3);
    expect(out.result.report.missingAssets).toEqual([M("b.png")]);
  });

  it("refuses an address on a private network", async () => {
    const page = `<img src="http://127.0.0.1:9/a.png"><img src="http://[::1]:9/b.png">`;
    const out = await rehostAssets(result([text("index.html", page)]), {
      hosts: [],
      fetchPage: defaultMediaFetch,
      maxAssets: 100
    });
    expect(body(out.result, "index.html")).toBe(page);
    expect(out.result.report.missingAssets.sort()).toEqual(
      ["http://127.0.0.1:9/a.png", "http://[::1]:9/b.png"].sort()
    );
    await expect(defaultMediaFetch("http://127.0.0.1:9/a.png")).rejects.toThrow(
      /not a public address/
    );
  });

  it("refuses a public address that redirects to a private one, or a name that resolves to one", async () => {
    const requested: string[] = [];
    const fetchPage = publicFetch({
      env: {},
      resolve: async (host) => [
        { address: host === "inside.example.org" ? "10.0.0.5" : "93.184.216.34", family: 4 }
      ],
      fetch: async (url) => {
        requested.push(url);
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" }
        });
      }
    });
    const page = `<img src="${M("hop.png")}"><img src="https://inside.example.org/a.png">`;
    const out = await rehostAssets(result([text("index.html", page)]), {
      hosts: [],
      fetchPage,
      maxAssets: 100
    });
    expect(requested).toEqual([M("hop.png")]);
    expect(out.result.assets).toEqual([]);
    expect(body(out.result, "index.html")).toBe(page);
  });
});

describe("downloads that began during the crawl", () => {
  it("are used by the asset step and not fetched again", async () => {
    const net = network({ [M("a.png")]: image(1), [M("late.png")]: image(2) });
    const media = new MediaDownloads({ fetchPage: net.fetchPage, maxAssets: 100 });
    media.scan(`<img src="${M("a.png")}">`, "html");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(net.requests).toEqual([M("a.png")]);
    const out = await rehostAssets(
      result([text("index.html", `<img src="${M("a.png")}"><img src="${M("late.png")}">`)]),
      { hosts: [], fetchPage: net.fetchPage, maxAssets: 100, media }
    );
    expect(net.requests).toEqual([M("a.png"), M("late.png")]);
    expect(out.downloaded).toBe(2);
    expect(body(out.result, "index.html")).not.toContain("example.org");
  });
});
