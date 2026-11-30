import { describe, expect, it } from "vitest";

import { ASSET_MAP_PATH, parseAssetMap } from "@flagstage/plugins";

import { hostedPath, normalizeHosts, rehostAssets } from "./assets";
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

function network(files: Record<string, Uint8Array | number>) {
  const requests: string[] = [];
  const fetchPage = async (url: string): Promise<Fetched | null> => {
    requests.push(url);
    const hit = files[url];
    if (typeof hit === "number") return { status: hit, body: new Uint8Array(), contentType: "" };
    if (!hit) return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
    return { status: 200, body: hit, contentType: "image/png" };
  };
  return { requests, fetchPage };
}

const body = (out: ImportResult, path: string) => {
  const file = [...out.pages, ...out.assets].find((item) => item.path === path);
  return file ? dec.decode(file.body) : null;
};

describe("hosts", () => {
  it("keeps hostnames and drops schemes, paths, and nonsense", () => {
    expect(
      normalizeHosts([
        "https://CDN.Example.net/photos",
        "cdn.example.net",
        "img.example.com:8443",
        "",
        "a b",
        "-x"
      ])
    ).toEqual(["cdn.example.net", "img.example.com:8443"]);
  });

  it("stores an address at the same path every time", () => {
    const url = "https://cdn.example.net/photos/a%20b.png?v=2";
    expect(hostedPath(url)).toBe(hostedPath(url));
    expect(hostedPath(url)).toMatch(/^assets\/hosted\/[0-9a-f]{64}\/a-b\.png$/);
    expect(hostedPath("https://cdn.example.net/photos/a%20b.png?v=3")).not.toBe(hostedPath(url));
  });

  it("does not give distinct addresses the same hosted path", () => {
    expect(hostedPath("https://cdn.example.net/assets/same.png?v=461779")).not.toBe(
      hostedPath("https://cdn.example.net/assets/same.png?v=685909")
    );
  });
});

describe("rehostAssets", () => {
  const A = "https://cdn.example.net/photos/a.png";
  const B = "https://cdn.example.net/photos/b.png";

  it("copies each file once, rewrites every reference, and leaves nothing on the old host", async () => {
    const net = network({ [A]: png(800, 600), [B]: png(100, 50), [`${A}?v=2`]: png(800, 600) });
    const out = await rehostAssets(
      result(
        [
          text(
            "index.html",
            `<img src="${A}" srcset="${A} 800w, //cdn.example.net/photos/b.png 100w" alt="A"><div style="background:url(&quot;${B}&quot;)"></div><a href="${A}?v=2#top">x</a>`
          ),
          text("_inc/header.html", `<img src='${B}'>`),
          text("_templates/story.html", `<img src="${A}">`),
          text("feed.xml", `<rss><enclosure url="${A}"/></rss>`, "application/xml"),
          text("img?x=1.html", `<a href="https://cdn.example.net:9/not-listed.png">link</a>`)
        ],
        [text("css/site.css", `.x{background:url(${B})}`, "text/css")]
      ),
      { hosts: ["cdn.example.net"], fetchPage: net.fetchPage, maxAssets: 100 }
    );
    const everything = [...out.result.pages, ...out.result.assets]
      .filter((file) => !file.path.startsWith(".flagstage/") && !/\.png$/.test(file.path))
      .map((file) => dec.decode(file.body))
      .join("\n");
    expect(everything).not.toContain("cdn.example.net/photos");
    expect(everything).toContain("cdn.example.net:9");
    const a = hostedPath(A);
    const b = hostedPath(B);
    expect(body(out.result, "index.html")).toContain(
      `<img src="/${a}" srcset="/${a} 800w, /${b} 100w"`
    );
    expect(body(out.result, "index.html")).toContain(`url(&quot;/${b}&quot;)`);
    expect(body(out.result, "index.html")).toContain(`href="/${a}#top"`);
    expect(body(out.result, "_inc/header.html")).toBe(`<img src='/${b}'>`);
    expect(body(out.result, "_templates/story.html")).toBe(`<img src="/${a}">`);
    expect(body(out.result, "feed.xml")).toContain(`url="/${a}"`);
    expect(body(out.result, "css/site.css")).toBe(`.x{background:url(/${b})}`);
    expect(net.requests.sort()).toEqual([A, `${A}?v=2`, B].sort());
    expect(out.downloaded).toBe(3);
  });

  it("stores files with the same bytes once", async () => {
    const net = network({ [A]: png(10, 10), [`${A}?v=2`]: png(10, 10), [B]: png(10, 10, 9) });
    const out = await rehostAssets(
      result([text("index.html", `<img src="${A}"><img src="${A}?v=2"><img src="${B}">`)]),
      { hosts: ["cdn.example.net"], fetchPage: net.fetchPage, maxAssets: 100 }
    );
    expect(out.result.assets).toHaveLength(2);
    const html = body(out.result, "index.html") ?? "";
    expect(html.match(new RegExp(hostedPath(A), "g"))).toHaveLength(2);
    expect(Object.values(out.map.urls).filter((path) => path === `/${hostedPath(A)}`)).toHaveLength(
      2
    );
  });

  it("writes the rewrite map with image sizes, and later imports can read it", async () => {
    const net = network({ [A]: png(800, 600) });
    const out = await rehostAssets(
      result(
        [text("index.html", `<img src="${A}"><img src="/uploads/local.png">`)],
        [{ path: "uploads/local.png", body: png(40, 30, 3), contentType: "image/png" }]
      ),
      {
        sourceUrl: "https://www.example.com/",
        hosts: ["cdn.example.net"],
        fetchPage: net.fetchPage,
        maxAssets: 100
      }
    );
    const map = parseAssetMap(body(out.result, ASSET_MAP_PATH));
    expect(map.urls[A]).toBe(`/${hostedPath(A)}`);
    expect(map.urls["https://www.example.com/uploads/local.png"]).toBe("/uploads/local.png");
    expect(map.files[`/${hostedPath(A)}`]).toMatchObject({
      width: 800,
      height: 600,
      contentType: "image/png"
    });
    expect(map.files["/uploads/local.png"]).toMatchObject({ width: 40, height: 30 });
    expect(map).toEqual(out.map);
  });

  it("does not download again what the previous snapshot has", async () => {
    const files = { [A]: png(800, 600), [B]: png(5, 5, 1), [`${A}?v=2`]: png(800, 600, 7) };
    const first = await rehostAssets(
      result([text("index.html", `<img src="${A}"><img src="${B}">`)]),
      { hosts: ["cdn.example.net"], fetchPage: network(files).fetchPage, maxAssets: 100 }
    );
    const kept = new Map(
      [...first.result.pages, ...first.result.assets].map((f) => [f.path, f.body])
    );
    const again = network(files);
    const second = await rehostAssets(
      result([text("index.html", `<img src="${A}"><img src="${B}"><img src="${A}?v=2">`)]),
      {
        hosts: ["cdn.example.net"],
        fetchPage: again.fetchPage,
        maxAssets: 100,
        previous: async (path) => kept.get(path) ?? null
      }
    );
    expect(again.requests).toEqual([`${A}?v=2`]);
    expect(second.reused).toBe(2);
    expect(second.result.assets.map((f) => f.path).sort()).toEqual(
      [hostedPath(A), hostedPath(B), hostedPath(`${A}?v=2`)].sort()
    );
    expect(second.map.urls[A]).toBe(`/${hostedPath(A)}`);
  });

  it("downloads again when the stored copy no longer matches the map", async () => {
    const files = { [A]: png(800, 600) };
    const first = await rehostAssets(result([text("index.html", `<img src="${A}">`)]), {
      hosts: ["cdn.example.net"],
      fetchPage: network(files).fetchPage,
      maxAssets: 100
    });
    const kept = new Map(
      [...first.result.pages, ...first.result.assets].map((f) => [f.path, f.body])
    );
    kept.set(hostedPath(A), new Uint8Array([1, 2, 3]));
    const again = network(files);
    await rehostAssets(result([text("index.html", `<img src="${A}">`)]), {
      hosts: ["cdn.example.net"],
      fetchPage: again.fetchPage,
      maxAssets: 100,
      previous: async (path) => kept.get(path) ?? null
    });
    expect(again.requests).toEqual([A]);
  });

  it("leaves an address that did not download, and reports it", async () => {
    const net = network({ [A]: png(8, 8), [B]: 500 });
    const out = await rehostAssets(
      result([text("index.html", `<img src="${A}"><img src="${B}">`)]),
      {
        hosts: ["cdn.example.net"],
        fetchPage: net.fetchPage,
        maxAssets: 100
      }
    );
    expect(body(out.result, "index.html")).toBe(`<img src="/${hostedPath(A)}"><img src="${B}">`);
    expect(out.result.report.missingAssets).toEqual([B]);
  });

  it("stops at the asset cap, counting the files the importer already stored", async () => {
    const net = network({ [A]: png(8, 8), [B]: png(9, 9) });
    const out = await rehostAssets(
      result(
        [text("index.html", `<img src="${A}"><img src="${B}">`)],
        [{ path: "x.png", body: png(1, 1), contentType: "image/png" }]
      ),
      { hosts: ["cdn.example.net"], fetchPage: net.fetchPage, maxAssets: 2 }
    );
    expect(out.result.assets).toHaveLength(2);
    expect(net.requests).toHaveLength(1);
    expect(out.result.report.missingAssets).toHaveLength(1);
  });

  it("leaves a link to another site alone, and writes no map for a site with no images", async () => {
    const net = network({});
    const input = result([text("index.html", `<a href="${A}">a file</a>`)]);
    const out = await rehostAssets(input, { hosts: [], fetchPage: net.fetchPage, maxAssets: 10 });
    expect(out.result.pages).toEqual(input.pages);
    expect(net.requests).toEqual([]);
  });

  it("records addresses an importer copied itself", async () => {
    const out = await rehostAssets(
      {
        ...result(
          [text("index.html", "<p>x</p>")],
          [{ path: "assets/contentful/a1/hero.png", body: png(20, 10), contentType: "image/png" }]
        ),
        assetRewrites: [
          {
            from: "https://images.ctfassets.net/s/a1/hero.png",
            to: "/assets/contentful/a1/hero.png"
          }
        ]
      },
      { hosts: [], fetchPage: network({}).fetchPage, maxAssets: 10 }
    );
    expect(out.map.urls["https://images.ctfassets.net/s/a1/hero.png"]).toBe(
      "/assets/contentful/a1/hero.png"
    );
    expect(out.map.files["/assets/contentful/a1/hero.png"]).toMatchObject({
      width: 20,
      height: 10
    });
  });

  it("handles a few hundred pages", async () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 25; i += 1)
      files[`https://cdn.example.net/p/${i}.png`] = png(10 + i, 10, i);
    const pages = Array.from({ length: 300 }, (_, i) =>
      text(
        `p/${i}/index.html`,
        `<img src="https://cdn.example.net/p/${i % 25}.png" srcset="//cdn.example.net/p/${(i + 1) % 25}.png 2x">`
      )
    );
    const net = network(files);
    const out = await rehostAssets(result(pages), {
      hosts: ["cdn.example.net"],
      fetchPage: net.fetchPage,
      maxAssets: 1000
    });
    expect(net.requests).toHaveLength(25);
    for (const page of out.result.pages) {
      if (page.path.endsWith(".html"))
        expect(dec.decode(page.body)).not.toContain("cdn.example.net");
    }
    expect(Object.keys(out.map.urls)).toHaveLength(25);
  });
});
