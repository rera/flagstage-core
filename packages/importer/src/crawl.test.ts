import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import type { BlobStore, StoredObject } from "@flagstage/storage";

import { captureFileKey, loadProgress, progressKey, rawPageKey, saveProgress } from "./capture";
import { crawlSite, type CrawlOptions } from "./crawl";
import { parseRobots } from "./discover";
import type { Fetched, PageFetch } from "./types";

const TEXT = new TextDecoder();

function memoryStore(): BlobStore & { files: Map<string, StoredObject> } {
  const files = new Map<string, StoredObject>();
  return {
    files,
    async put(key, body, contentType) {
      files.set(key, { body, contentType: contentType ?? "application/octet-stream" });
    },
    async get(key) {
      return files.get(key) ?? null;
    },
    async list(prefix) {
      return [...files.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, size: files.get(key)?.body.byteLength ?? 0 }));
    },
    async delete(key) {
      files.delete(key);
    },
    async copy(from, to) {
      const object = files.get(from);
      if (!object) throw new Error(`Missing ${from}`);
      files.set(to, { body: new Uint8Array(object.body), contentType: object.contentType });
    }
  };
}

function html(body: string): Fetched {
  return {
    status: 200,
    body: new TextEncoder().encode(body),
    contentType: "text/html; charset=utf-8"
  };
}

function text(body: string, contentType: string): Fetched {
  return { status: 200, body: new TextEncoder().encode(body), contentType };
}

function bytes(body: Uint8Array, contentType: string): Fetched {
  return { status: 200, body, contentType };
}

const caps = { maxPages: 20, maxDepth: 2, maxAssets: 20 };

function crawl(
  partial: Omit<CrawlOptions, "appOrigin" | "siteId" | "caps"> & { caps?: CrawlOptions["caps"] }
) {
  return crawlSite({
    appOrigin: "http://localhost:3000",
    siteId: "site-1",
    caps,
    concurrency: 2,
    hostIntervalMs: 0,
    ...partial
  });
}

describe("robots.txt", () => {
  it("lets the longest allow win and prefers the crawler group over *", () => {
    const star = parseRobots(`User-agent: *\nDisallow: /docs\nAllow: /docs/public\n`);
    expect(star.allowed("/docs/secret")).toBe(false);
    expect(star.allowed("/docs/public")).toBe(true);
    expect(star.allowed("/docs/public/page")).toBe(true);
    expect(star.allowed("/about")).toBe(true);

    const specific = parseRobots(
      [
        "User-agent: *",
        "Disallow:",
        "User-agent: FlagstageCrawler",
        "Disallow: /members",
        "Allow: /members/public"
      ].join("\n")
    );
    expect(specific.allowed("/members")).toBe(false);
    expect(specific.allowed("/members/public")).toBe(true);
    expect(specific.allowed("/news")).toBe(true);
    expect(specific.sitemaps).toEqual([]);
  });
});

describe("public crawler discovery", () => {
  it("reads a sitemap index, a gzip nested sitemap, and /sitemap.xml, and skips robots disallows", async () => {
    const origin = "https://garden.example";
    const nested = `<urlset>
      <url><loc>${origin}/news</loc></url>
      <url><loc>${origin}/blocked</loc></url>
      <url><loc>${origin}/tour</loc></url>
    </urlset>`;
    const requested: string[] = [];
    const stages: string[] = [];
    let pagesFound = 0;
    let pagesProcessed = 0;
    const result = await crawl({
      sourceUrl: origin,
      seeds: ["/"],
      fetchPage: async (url) => {
        const parsed = new URL(url);
        requested.push(parsed.pathname);
        if (parsed.pathname === "/robots.txt") {
          return text(
            [
              "User-agent: *",
              "Disallow: /blocked",
              "Sitemap: https://cdn.example/sitemap.xml",
              `Sitemap: ${origin}/maps/index.xml`
            ].join("\n"),
            "text/plain"
          );
        }
        if (parsed.pathname === "/maps/index.xml") {
          return text(
            `<sitemapindex><sitemap><loc>${origin}/maps/pages.xml.gz</loc></sitemap></sitemapindex>`,
            "application/xml"
          );
        }
        if (parsed.pathname === "/maps/pages.xml.gz") {
          return bytes(gzipSync(Buffer.from(nested)), "application/gzip");
        }
        if (parsed.pathname === "/sitemap.xml") {
          return text(
            `<urlset><url><loc>${origin}/from-root</loc></url></urlset>`,
            "application/xml"
          );
        }
        if (parsed.pathname === "/") {
          return html(
            `<!doctype html><a href="${origin}/news">News</a><a href="/not-in-sitemap">Extra</a>`
          );
        }
        if (
          parsed.pathname === "/news" ||
          parsed.pathname === "/tour" ||
          parsed.pathname === "/from-root"
        ) {
          return html(`<!doctype html><p>${parsed.pathname}</p>`);
        }
        if (parsed.pathname === "/blocked" || parsed.pathname === "/not-in-sitemap") {
          return html("<p>should not fetch</p>");
        }
        return { status: 404, body: new Uint8Array(), contentType: "text/html" };
      },
      onProgress: (progress) => {
        if (progress.stage) stages.push(progress.stage);
        pagesFound = progress.pagesFound;
        pagesProcessed = progress.pagesProcessed ?? pagesProcessed;
      }
    });

    expect(requested).toContain("/robots.txt");
    expect(requested).toContain("/maps/index.xml");
    expect(requested).toContain("/maps/pages.xml.gz");
    expect(requested).toContain("/sitemap.xml");
    expect(requested).not.toContain("/blocked");
    expect(requested).not.toContain("/not-in-sitemap");
    expect(requested.some((path) => path.startsWith("/wp-"))).toBe(false);
    expect(result.pages.map((file) => file.path).sort()).toEqual([
      "from-root/index.html",
      "index.html",
      "news/index.html",
      "tour/index.html"
    ]);
    const home = TEXT.decode(result.pages.find((file) => file.path === "index.html")?.body);
    expect(home).toContain('href="/news"');
    expect(home).toContain(`href="${origin}/not-in-sitemap"`);
    expect(home).not.toContain('href="/not-in-sitemap"');
    expect(stages).toContain("discovering");
    expect(stages).toContain("crawling");
    expect(stages).toContain("rewriting");
    expect(pagesFound).toBe(4);
    expect(pagesProcessed).toBe(4);
    expect(result.stats).toMatchObject({ stage: "rewriting", pagesProcessed: 4, pagesDone: 4 });
  });

  it("does not fetch a path disallowed for FlagstageCrawler and still follows links when no sitemap exists", async () => {
    const origin = "https://club.example";
    const requested: string[] = [];
    const result = await crawl({
      sourceUrl: origin,
      fetchPage: async (url) => {
        const path = new URL(url).pathname;
        requested.push(path);
        if (path === "/robots.txt") {
          return text(
            [
              "User-agent: *",
              "Disallow:",
              "User-agent: FlagstageCrawler",
              "Disallow: /members"
            ].join("\n"),
            "text/plain"
          );
        }
        if (path === "/")
          return html(`<a href="/calendar">Calendar</a><a href="/members">Members</a>`);
        if (path === "/calendar") return html("<p>calendar</p>");
        if (path === "/members") return html("<p>secret</p>");
        return { status: 404, body: new Uint8Array(), contentType: "text/html" };
      }
    });
    expect(requested).toContain("/calendar");
    expect(requested).not.toContain("/members");
    expect(requested).not.toContain("/sitemap_index.xml");
    expect(result.pages.map((file) => file.path).sort()).toEqual([
      "calendar/index.html",
      "index.html"
    ]);
    expect(result.redirects).toEqual([]);
  });

  it("imports an explicit URL list and does not crawl the sitemap", async () => {
    const origin = "https://list.example";
    const requested: string[] = [];
    const result = await crawl({
      sourceUrl: origin,
      urls: [`${origin}/only`, "/two", "https://other.example/skip", ""],
      fetchPage: async (url) => {
        const path = new URL(url).pathname;
        requested.push(path);
        if (path === "/robots.txt") {
          return text("User-agent: FlagstageCrawler\nDisallow: /two/private\n", "text/plain");
        }
        if (path === "/sitemap.xml") {
          return text(
            `<urlset><url><loc>${origin}/from-sitemap</loc></url></urlset>`,
            "application/xml"
          );
        }
        if (path === "/" || path === "/only" || path === "/two" || path === "/from-sitemap") {
          return html(`<a href="${origin}/from-sitemap">More</a><p>${path}</p>`);
        }
        return { status: 404, body: new Uint8Array(), contentType: "text/html" };
      }
    });
    expect(requested).not.toContain("/sitemap.xml");
    expect(requested).not.toContain("/from-sitemap");
    expect(result.pages.map((file) => file.path).sort()).toEqual([
      "only/index.html",
      "two/index.html"
    ]);
  });
});

describe("public crawler streaming", () => {
  it("rewrites links to relative only for imported pages and assets", async () => {
    const origin = "https://rewrite.example";
    const store = memoryStore();
    const prefix = "imports/rewrite/";
    const result = await crawl({
      sourceUrl: origin,
      urls: [`${origin}/`, `${origin}/kept`],
      store,
      capturePrefix: prefix,
      fetchPage: async (url) => {
        const path = new URL(url).pathname;
        if (path === "/robots.txt")
          return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
        if (path === "/") {
          return html(`<!doctype html>
            <a href="${origin}/kept">Kept</a>
            <a href="${origin}/other">Other</a>
            <a href="/other">Other rel</a>
            <a href="/kept#top">Kept hash</a>
            <img src="${origin}/logo.png">
            <img src="https://cdn.example/x.png">`);
        }
        if (path === "/kept") return html("<p>kept</p>");
        if (path === "/logo.png") return bytes(new Uint8Array([1, 2, 3]), "image/png");
        return { status: 404, body: new Uint8Array(), contentType: "text/html" };
      }
    });
    expect(result.pages.every((file) => file.body.byteLength === 0)).toBe(true);
    expect(result.assets.every((file) => file.body.byteLength === 0)).toBe(true);
    const home = TEXT.decode(store.files.get(captureFileKey(prefix, "index.html"))?.body);
    expect(home).toContain('href="/kept"');
    expect(home).toContain('href="/kept#top"');
    expect(home).toContain(`href="${origin}/other"`);
    expect(home).not.toContain('href="/other"');
    expect(home).toContain('src="/logo.png"');
    expect(home).toContain("https://cdn.example/x.png");
    expect(store.files.get(captureFileKey(prefix, "logo.png"))?.body).toEqual(
      new Uint8Array([1, 2, 3])
    );
  });

  it("skips pages already recorded in the progress file", async () => {
    const origin = "https://resume.example";
    const store = memoryStore();
    const prefix = "imports/resume/";
    await saveProgress(store, prefix, {
      version: 1,
      origin,
      pages: ["/a"],
      assets: [],
      skipped: [],
      missingAssets: [],
      cssBackgrounds: []
    });
    await store.put(
      captureFileKey(prefix, "a/index.html"),
      new TextEncoder().encode("<p>a</p>"),
      "text/html; charset=utf-8"
    );
    const fetched: string[] = [];
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      fetched.push(path);
      if (path === "/sitemap.xml") {
        return text(
          `<urlset>
            <url><loc>${origin}/a</loc></url>
            <url><loc>${origin}/b</loc></url>
            <url><loc>${origin}/c</loc></url>
          </urlset>`,
          "application/xml"
        );
      }
      if (path === "/b" || path === "/c") return html(`<p>${path}</p>`);
      if (path === "/") return html("<p>home</p>");
      return { status: 404, body: new Uint8Array(), contentType: "text/html" };
    };
    const first = await crawl({
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      caps: { maxPages: 10, maxDepth: 2, maxAssets: 5 },
      fetchPage
    });
    expect(fetched).toContain("/b");
    expect(fetched).toContain("/c");
    expect(fetched).not.toContain("/a");
    expect(first.pages.map((file) => file.path).sort()).toEqual([
      "a/index.html",
      "b/index.html",
      "c/index.html"
    ]);

    const again: string[] = [];
    await crawl({
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      caps: { maxPages: 10, maxDepth: 2, maxAssets: 5 },
      fetchPage: async (url) => {
        again.push(new URL(url).pathname);
        return fetchPage(url);
      }
    });
    expect(again).not.toContain("/a");
    expect(again).not.toContain("/b");
    expect(again).not.toContain("/c");
  });

  it("resumes after a failure and fetches only what was not recorded", async () => {
    const origin = "https://failing.example";
    const store = memoryStore();
    const prefix = "imports/failing/";
    const fetched: string[] = [];
    const site =
      (failOn: string | null): PageFetch =>
      async (url) => {
        const path = new URL(url).pathname;
        fetched.push(path);
        if (path === failOn) throw new Error("connection reset");
        if (path === "/robots.txt") return text("", "text/plain");
        if (path === "/sitemap.xml") {
          return text(
            `<urlset>${["/a", "/b", "/c"].map((page) => `<url><loc>${origin}${page}</loc></url>`).join("")}</urlset>`,
            "application/xml"
          );
        }
        return html(`<p>${path}</p>`);
      };
    const options = {
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      concurrency: 1,
      caps: { maxPages: 10, maxDepth: 1, maxAssets: 5 }
    };
    await expect(crawl({ ...options, fetchPage: site("/c") })).rejects.toThrow("connection reset");
    expect((await loadProgress(store, prefix, origin)).pages).toEqual(["/a", "/b"]);

    fetched.length = 0;
    const result = await crawl({ ...options, fetchPage: site(null) });
    expect(fetched.filter((path) => path.length > 1 && !path.includes("."))).toEqual(["/c"]);
    expect(result.pages.map((file) => file.path).sort()).toEqual([
      "a/index.html",
      "b/index.html",
      "c/index.html"
    ]);
  });

  it("never reports fewer pages found than done when a links-mode crawl resumes", async () => {
    const origin = "https://linked.example";
    const store = memoryStore();
    const prefix = "imports/linked/";
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/robots.txt" || path === "/sitemap.xml") {
        return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
      }
      if (path === "/gone")
        return { status: 404, body: new Uint8Array(), contentType: "text/html" };
      if (path === "/") {
        return html(
          ["/a", "/b", "/c", "/gone"].map((page) => `<a href="${page}">${page}</a>`).join("")
        );
      }
      return html(`<p>${path}</p>`);
    };
    const reports: Array<{ found: number; done: number }> = [];
    const options = {
      sourceUrl: origin,
      store,
      capturePrefix: prefix,
      concurrency: 1,
      caps: { maxPages: 10, maxDepth: 2, maxAssets: 5 },
      fetchPage,
      onProgress: (body: { pagesFound: number; pagesDone: number }) => {
        reports.push({ found: body.pagesFound, done: body.pagesDone });
      }
    };
    await crawl(options);
    reports.length = 0;

    await crawl(options);

    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every((item) => item.found >= item.done)).toBe(true);
    expect(reports.at(-1)?.done).toBe(5);
  });

  it("does not write progress segments for a crawl that was replaced", async () => {
    const origin = "https://replaced.example";
    const store = memoryStore();
    const prefix = "imports/replaced/";
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/robots.txt") return text("", "text/plain");
      if (path === "/sitemap.xml") {
        return text(
          `<urlset>${["/a", "/b"].map((page) => `<url><loc>${origin}${page}</loc></url>`).join("")}</urlset>`,
          "application/xml"
        );
      }
      return html(`<p>${path}</p>`);
    };
    const superseded = new Error("This import was replaced by another run.");
    superseded.name = "RunSupersededError";

    await expect(
      crawl({
        sourceUrl: origin,
        seeds: [],
        store,
        capturePrefix: prefix,
        concurrency: 1,
        caps: { maxPages: 10, maxDepth: 1, maxAssets: 5 },
        fetchPage,
        onProgress: (body) => {
          if (body.stage === "crawling" && body.pagesDone >= 1) throw superseded;
        }
      })
    ).rejects.toBe(superseded);

    expect([...store.files.keys()].filter((key) => key.startsWith(`${prefix}progress/`))).toEqual(
      []
    );
  });

  it("keeps a permanently skipped page skipped on resume and counts it once", async () => {
    const origin = "https://skips.example";
    const store = memoryStore();
    const prefix = "imports/skips/";
    const fetched: string[] = [];
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      fetched.push(path);
      if (path === "/robots.txt") return text("", "text/plain");
      if (path === "/sitemap.xml") {
        return text(
          `<urlset><url><loc>${origin}/a</loc></url><url><loc>${origin}/gone</loc></url></urlset>`,
          "application/xml"
        );
      }
      if (path === "/gone")
        return { status: 404, body: new Uint8Array(), contentType: "text/html" };
      return html(`<p>${path}</p>`);
    };
    const options = {
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      concurrency: 1,
      caps: { maxPages: 10, maxDepth: 1, maxAssets: 5 },
      fetchPage
    };
    await crawl(options);
    fetched.length = 0;
    const again = await crawl(options);
    expect(fetched).not.toContain("/gone");
    expect(again.stats.skipped).toEqual([{ path: "/gone", reason: "HTTP 404" }]);
    expect(again.stats.pagesProcessed).toBe(2);
    expect(again.report.missingAssets).toEqual(["/gone"]);
  });

  it("fetches a page again on resume when it failed with a server error", async () => {
    const origin = "https://flaky.example";
    const store = memoryStore();
    const prefix = "imports/flaky/";
    let healthy = false;
    const fetched: string[] = [];
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      fetched.push(path);
      if (path === "/robots.txt") return text("", "text/plain");
      if (path === "/sitemap.xml") {
        return text(
          `<urlset>${["/a", "/busy", "/slow", "/limited", "/gone"]
            .map((page) => `<url><loc>${origin}${page}</loc></url>`)
            .join("")}</urlset>`,
          "application/xml"
        );
      }
      if (path === "/gone")
        return { status: 404, body: new Uint8Array(), contentType: "text/html" };
      if (!healthy && path === "/busy") {
        return { status: 503, body: new Uint8Array(), contentType: "text/html" };
      }
      if (!healthy && path === "/slow") {
        return { status: 408, body: new Uint8Array(), contentType: "text/html" };
      }
      if (!healthy && path === "/limited") {
        return { status: 429, body: new Uint8Array(), contentType: "text/html" };
      }
      return html(`<p>${path}</p>`);
    };
    const options = {
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      concurrency: 1,
      caps: { maxPages: 10, maxDepth: 1, maxAssets: 5 },
      fetchPage
    };
    const first = await crawl(options);
    expect(first.stats.skipped?.map((item) => item.path).sort()).toEqual([
      "/busy",
      "/gone",
      "/limited",
      "/slow"
    ]);

    healthy = true;
    fetched.length = 0;
    const again = await crawl(options);

    expect(fetched.filter((path) => path.length > 1 && !path.includes("."))).toEqual([
      "/busy",
      "/slow",
      "/limited"
    ]);
    expect(again.pages.map((file) => file.path).sort()).toEqual([
      "a/index.html",
      "busy/index.html",
      "limited/index.html",
      "slow/index.html"
    ]);
    expect(again.stats.skipped).toEqual([{ path: "/gone", reason: "HTTP 404" }]);
    expect(again.stats.pagesProcessed).toBe(5);
    expect(again.report.missingAssets).toEqual(["/gone"]);
  });

  it("fetches the stylesheets of pages finished before a failure when the crawl resumes", async () => {
    const origin = "https://styled.example";
    const store = memoryStore();
    const prefix = "imports/styled/";
    const fetched: string[] = [];
    const fetchPage =
      (failOn: string | null): PageFetch =>
      async (url) => {
        const path = new URL(url).pathname;
        fetched.push(path);
        if (path === failOn) throw new Error("connection reset");
        if (path === "/robots.txt") return text("", "text/plain");
        if (path === "/sitemap.xml") {
          return text(
            `<urlset>${["/a", "/b", "/c"]
              .map((page) => `<url><loc>${origin}${page}</loc></url>`)
              .join("")}</urlset>`,
            "application/xml"
          );
        }
        if (path.endsWith(".css")) return text("body{}", "text/css");
        return html(`<link rel="stylesheet" href="${path}.css"><p>${path}</p>`);
      };
    const options = {
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      concurrency: 1,
      caps: { maxPages: 10, maxDepth: 1, maxAssets: 10 }
    };
    await expect(crawl({ ...options, fetchPage: fetchPage("/c") })).rejects.toThrow(
      "connection reset"
    );

    const result = await crawl({ ...options, fetchPage: fetchPage(null) });

    expect(result.assets.map((file) => file.path).sort()).toEqual(["a.css", "b.css", "c.css"]);
    for (const name of ["a", "b", "c"]) {
      expect(store.files.has(captureFileKey(prefix, `${name}.css`))).toBe(true);
    }
    expect(result.report.missingAssets).toEqual([]);
  });

  it("rewrites from the page as served, so resuming after the rewrite step gives the same pages", async () => {
    const origin = "https://rewrite.example";
    const store = memoryStore();
    const prefix = "imports/rewrite/";
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/robots.txt") return text("", "text/plain");
      if (path === "/sitemap.xml") {
        return text(
          `<urlset><url><loc>${origin}/a</loc></url><url><loc>${origin}/b</loc></url></urlset>`,
          "application/xml"
        );
      }
      if (path === "/a") return html(`<a href="${origin}/b">b</a>`);
      return html("<p>b</p>");
    };
    const options = {
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      caps: { maxPages: 10, maxDepth: 1, maxAssets: 5 },
      fetchPage
    };
    await crawl(options);
    const rewritten = TEXT.decode(store.files.get(captureFileKey(prefix, "a/index.html"))?.body);
    expect(rewritten).toContain('href="/b"');
    expect(TEXT.decode(store.files.get(rawPageKey(prefix, "a/index.html"))?.body)).toContain(
      `href="${origin}/b"`
    );

    await crawl(options);
    expect(TEXT.decode(store.files.get(captureFileKey(prefix, "a/index.html"))?.body)).toBe(
      rewritten
    );
  });

  it("streams a few thousand pages without retaining their bytes", async () => {
    const origin = "https://large.example";
    const total = 5_000;
    const store = memoryStore();
    const prefix = "imports/large/";
    const concurrency = 6;
    let inFlight = 0;
    let peak = 0;
    let pageFetches = 0;
    let storedAtFetch200 = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const timer = setTimeout(release, 8_000);
    const locs = Array.from(
      { length: total },
      (_, index) => `<url><loc>${origin}/p/${index}</loc></url>`
    ).join("");
    const filler = "x".repeat(1024);
    const started = Date.now();
    const result = await crawl({
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      concurrency,
      caps: { maxPages: total + 10, maxDepth: 1, maxAssets: 1 },
      fetchPage: async (url) => {
        const path = new URL(url).pathname;
        if (path === "/robots.txt") {
          return text(`Sitemap: ${origin}/sitemap.xml\n`, "text/plain");
        }
        if (path === "/sitemap.xml") return text(`<urlset>${locs}</urlset>`, "application/xml");
        if (path === "/") return html("<p>home</p>");
        const match = path.match(/^\/p\/(\d+)$/);
        if (!match) return { status: 404, body: new Uint8Array(), contentType: "text/html" };
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        pageFetches += 1;
        if (pageFetches === 200) {
          storedAtFetch200 = [...store.files.keys()].filter((key) =>
            key.startsWith(`${prefix}raw/`)
          ).length;
        }
        if (inFlight >= concurrency) release();
        await gate;
        inFlight -= 1;
        return html(`<!doctype html><title>${match[1]}</title><p>${filler}</p>`);
      }
    });
    clearTimeout(timer);
    const elapsed = Date.now() - started;
    const stored = [...store.files.keys()].filter((key) => key.startsWith(`${prefix}files/`));
    const retained = result.pages.reduce((sum, file) => sum + file.body.byteLength, 0);
    expect(result.pages).toHaveLength(total);
    expect(stored).toHaveLength(total);
    expect(retained).toBe(0);
    expect(peak).toBeGreaterThanOrEqual(concurrency);
    expect(peak).toBeLessThanOrEqual(concurrency);
    expect(storedAtFetch200).toBeGreaterThan(40);
    expect(elapsed).toBeLessThan(20_000);
    expect(store.files.has(progressKey(prefix))).toBe(false);
    const progress = await loadProgress(store, prefix, origin);
    expect(progress.pages).toHaveLength(total);
  }, 30_000);

  it("writes progress in small segments instead of rewriting one growing file", async () => {
    const origin = "https://segments.example";
    const store = memoryStore();
    const prefix = "imports/segments/";
    const total = 200;
    const sizes: number[] = [];
    const put = store.put.bind(store);
    store.put = async (key, body, contentType) => {
      if (key.startsWith(`${prefix}progress/`)) sizes.push(body.byteLength);
      return put(key, body, contentType);
    };
    const locs = Array.from(
      { length: total },
      (_, index) => `<url><loc>${origin}/p/${index}</loc></url>`
    ).join("");
    await crawl({
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      caps: { maxPages: total + 10, maxDepth: 1, maxAssets: 1 },
      fetchPage: async (url) => {
        const path = new URL(url).pathname;
        if (path === "/robots.txt") return text("", "text/plain");
        if (path === "/sitemap.xml") return text(`<urlset>${locs}</urlset>`, "application/xml");
        return html(`<p>${path}</p>`);
      }
    });
    expect(sizes.length).toBeGreaterThanOrEqual(total / 25);
    expect(Math.max(...sizes)).toBeLessThan(2_000);
    expect((await loadProgress(store, prefix, origin)).pages).toHaveLength(total);
  });
});

describe("media in a crawl", () => {
  const origin = "https://media-site.example";
  const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  function site(events: string[] = []) {
    const pages: Record<string, string> = {
      "/": `<!doctype html><title>home</title><meta property="og:image" content="${origin}/og.png"><link rel="stylesheet" href="/css/site.css"><a href="/two">two</a><img src="https://signed.example.org/img/token=w1280"><img src="/_image?id=1"><img data-src="/lazy.png" data-srcset="/lazy-2x.png 2x"><video poster="/poster.jpg"></video><img data-original="/original.png">`,
      "/two": `<!doctype html><title>two</title><p>second page</p>`
    };
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      events.push(`fetch:${path}`);
      if (path === "/robots.txt") return text("User-agent: *\nAllow: /", "text/plain");
      const body = pages[path];
      if (body) return html(body);
      if (path === "/css/site.css")
        return text(".a{background:url(https://signed.example.org/bg=w10)}", "text/css");
      if (/\.(?:png|jpg)$/.test(path)) return bytes(photo, "image/png");
      return { status: 404, body: new Uint8Array(), contentType: "text/html" };
    };
    return { fetchPage, events };
  }

  it("hands each page and stylesheet to the media scanner as it is captured", async () => {
    const { fetchPage, events } = site();
    await crawl({
      sourceUrl: origin,
      concurrency: 1,
      fetchPage,
      media: {
        scan(scanned, kind) {
          events.push(`scan:${kind}:${/<title>(\w+)<\/title>/.exec(scanned)?.[1] ?? "css"}`);
        }
      }
    });
    expect(events.indexOf("scan:html:home")).toBeGreaterThan(-1);
    expect(events.indexOf("scan:html:home")).toBeLessThan(events.indexOf("fetch:/two"));
    expect(events.indexOf("scan:html:two")).toBeGreaterThan(events.indexOf("fetch:/two"));
    expect(events).toContain("scan:css:css");
  });

  it("fetches the site's own media in lazy-loading and head attributes, and does not take a media address for a page", async () => {
    const { fetchPage, events } = site();
    const result = await crawl({ sourceUrl: origin, concurrency: 1, fetchPage });
    const requested = events.filter((event) => event.startsWith("fetch:")).map((e) => e.slice(6));
    for (const path of [
      "/og.png",
      "/lazy.png",
      "/lazy-2x.png",
      "/poster.jpg",
      "/original.png",
      "/css/site.css"
    ]) {
      expect(requested, path).toContain(path);
    }
    expect(requested).not.toContain("/_image");
    expect(result.assets.map((file) => file.path)).not.toContain("_image/index.html");
    const home = TEXT.decode(result.pages.find((file) => file.path === "index.html")?.body);
    expect(home).toContain('data-src="/lazy.png"');
    expect(home).toContain('poster="/poster.jpg"');
    expect(home).toContain('data-original="/original.png"');
    expect(home).toContain("https://signed.example.org/img/token=w1280");
  });

  it("scans the pages and stylesheets an interrupted crawl already captured", async () => {
    const store = memoryStore();
    const prefix = "imports/resumed-media/";
    await saveProgress(store, prefix, {
      version: 1,
      origin,
      pages: ["/"],
      assets: ["/css/site.css"],
      skipped: [],
      missingAssets: [],
      cssBackgrounds: []
    });
    await store.put(
      captureFileKey(prefix, "index.html"),
      new TextEncoder().encode(
        `<!doctype html><link rel="stylesheet" href="/css/site.css"><img src="https://signed.example.org/a.png">`
      ),
      "text/html; charset=utf-8"
    );
    await store.put(
      captureFileKey(prefix, "css/site.css"),
      new TextEncoder().encode(".a{background:url(https://signed.example.org/bg.png)}"),
      "text/css"
    );
    const scanned: string[] = [];
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/robots.txt") return text("User-agent: *\nAllow: /", "text/plain");
      return { status: 404, body: new Uint8Array(), contentType: "text/html" };
    };
    await crawl({
      sourceUrl: origin,
      concurrency: 1,
      store,
      capturePrefix: prefix,
      fetchPage,
      media: { scan: (scannedText, kind) => scanned.push(`${kind}:${scannedText}`) }
    });
    expect(scanned.filter((item) => item.startsWith("html:"))).toHaveLength(1);
    expect(scanned.filter((item) => item.startsWith("css:"))).toEqual([
      "css:.a{background:url(https://signed.example.org/bg.png)}"
    ]);
  });

  it("keeps a srcset address that has a comma in it whole", async () => {
    const remote = "https://res.example.org/upload/c_fill,w_200/a.jpg";
    const page = `<!doctype html><title>home</title><img srcset="${remote} 1x,/wide.png 2x">`;
    const fetchPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/") return html(page);
      if (path === "/wide.png") return bytes(photo, "image/png");
      return { status: 404, body: new Uint8Array(), contentType: "text/html" };
    };
    const result = await crawl({ sourceUrl: origin, concurrency: 1, fetchPage });
    const home = TEXT.decode(result.pages.find((file) => file.path === "index.html")?.body);
    expect(home).toContain(`srcset="${remote} 1x,/wide.png 2x"`);
  });
});

describe("pacing", () => {
  const paced = async (hostIntervalMs: number | undefined) => {
    const times: number[] = [];
    const fetchPage: PageFetch = async (url) => {
      times.push(Date.now());
      const path = new URL(url).pathname;
      if (path === "/robots.txt") return { status: 404, body: new Uint8Array(), contentType: "" };
      return html(`<!doctype html><title>${path}</title>`);
    };
    await crawl({
      sourceUrl: "https://garden.example",
      concurrency: 4,
      fetchPage,
      urls: ["/a", "/b", "/c", "/d"],
      ...(hostIntervalMs === undefined ? {} : { hostIntervalMs })
    });
    return times.sort((left, right) => left - right);
  };

  it("spaces requests to the site by the host interval, however many workers there are", async () => {
    const times = await paced(80);
    expect(times.length).toBeGreaterThanOrEqual(5);
    for (let index = 1; index < times.length; index += 1) {
      expect((times[index] ?? 0) - (times[index - 1] ?? 0)).toBeGreaterThanOrEqual(70);
    }
  });

  it("makes its requests together when the interval is zero", async () => {
    const times = await paced(0);
    expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeLessThan(70);
  });
});

describe("render report", () => {
  const origin = "https://render.example";
  const sitemap = (paths: string[]) =>
    text(
      `<urlset>${paths.map((path) => `<url><loc>${origin}${path}</loc></url>`).join("")}</urlset>`,
      "application/xml"
    );
  const withRendering = (body: string, rendering: Fetched["rendering"]): Fetched => ({
    ...html(body),
    ...(rendering ? { rendering } : {})
  });
  const fetchPage: PageFetch = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/sitemap.xml") return sitemap(["/", "/live", "/plain", "/more"]);
    return { status: 404, body: new Uint8Array(), contentType: "text/html" };
  };

  it("counts pages read without scripts and lists the data pages request, per page and in total", async () => {
    const renderPage: PageFetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/live") {
        return withRendering("<p>live</p>", {
          rendered: true,
          requests: [{ method: "GET", path: "/api/items", via: "fetch" }]
        });
      }
      if (path === "/plain") return withRendering("<p>plain</p>", { rendered: true, requests: [] });
      if (path === "/more") {
        return withRendering("<p>more</p>", {
          rendered: true,
          requests: [],
          requestsOmitted: 3
        });
      }
      return withRendering("<p>home</p>", {
        rendered: false,
        reason: "Chromium failed to start 3 times."
      });
    };
    const result = await crawl({ sourceUrl: origin, seeds: ["/"], fetchPage, renderPage });
    expect(result.stats.render).toEqual({
      rendered: 3,
      unrendered: 1,
      unrenderedPages: [{ path: "/", reason: "Chromium failed to start 3 times." }],
      pagesWithRuntimeRequests: 2,
      runtimeRequests: [
        {
          method: "GET",
          path: "/api/items",
          via: "fetch",
          pages: 1,
          samplePages: ["/live"]
        }
      ],
      runtimeRequestsOmitted: 1
    });
    expect(result.report.unrendered).toEqual({
      total: 1,
      pages: [
        {
          page: "/",
          kind: "unrendered",
          detail: "Read without running its scripts: Chromium failed to start 3 times."
        }
      ]
    });
  });

  it("reports nothing when no browser read the pages", async () => {
    const result = await crawl({
      sourceUrl: origin,
      seeds: ["/"],
      fetchPage: async (url) => {
        const path = new URL(url).pathname;
        if (path === "/sitemap.xml") return sitemap(["/", "/live"]);
        return html(`<p>${path}</p>`);
      }
    });
    expect(result.pages).toHaveLength(2);
    expect(result.stats.render).toBeUndefined();
    expect(result.report.unrendered).toBeUndefined();
  });

  it("keeps the pages an interrupted crawl already counted", async () => {
    const store = memoryStore();
    const prefix = "imports/render-resume/";
    await saveProgress(store, prefix, {
      version: 1,
      origin,
      pages: ["/"],
      assets: [],
      skipped: [],
      missingAssets: [],
      cssBackgrounds: [],
      render: {
        rendered: 0,
        unrendered: 1,
        unrenderedPages: [{ path: "/", reason: "Render failed." }],
        pagesWithRuntimeRequests: 0,
        runtimeRequests: [],
        runtimeRequestsOmitted: 0
      }
    });
    await store.put(
      captureFileKey(prefix, "index.html"),
      new TextEncoder().encode("<p>home</p>"),
      "text/html; charset=utf-8"
    );
    const result = await crawl({
      sourceUrl: origin,
      seeds: [],
      store,
      capturePrefix: prefix,
      fetchPage,
      renderPage: async () => withRendering("<p>live</p>", { rendered: true, requests: [] })
    });
    expect(result.stats.render?.unrendered).toBe(1);
    expect(result.stats.render?.rendered).toBe(3);
    expect(result.report.unrendered?.pages.map((item) => item.page)).toEqual(["/"]);
  });

  it("keeps the render tally of a crawl that failed, from its progress segments", async () => {
    const store = memoryStore();
    const prefix = "imports/render-segments/";
    const base = { sourceUrl: origin, seeds: [], store, capturePrefix: prefix, concurrency: 1 };
    await expect(
      crawl({
        ...base,
        fetchPage,
        renderPage: async (url) => {
          const path = new URL(url).pathname;
          if (path === "/plain") throw new Error("browser crashed");
          const rendering: Fetched["rendering"] =
            path === "/"
              ? { rendered: false, reason: "Render failed." }
              : { rendered: true, requests: [] };
          return withRendering(`<p>${path}</p>`, rendering);
        }
      })
    ).rejects.toThrow("browser crashed");

    const result = await crawl({
      ...base,
      fetchPage,
      renderPage: async () => withRendering("<p>live</p>", { rendered: true, requests: [] })
    });

    expect(result.stats.render?.unrendered).toBe(1);
    expect(result.stats.render?.rendered).toBe(3);
    expect(result.report.unrendered?.pages.map((item) => item.page)).toEqual(["/"]);
  });
});

it("drains active captures before reporting a failed crawl", async () => {
  const store = memoryStore();
  let finished = false;
  await expect(
    crawl({
      sourceUrl: "https://example.org",
      urls: ["/bad", "/slow"],
      store,
      capturePrefix: "capture/",
      fetchPage: async (url) => {
        const path = new URL(url).pathname;
        if (path === "/bad") throw new Error("interrupted");
        if (path === "/slow") {
          await new Promise((resolve) => setTimeout(resolve, 10));
          finished = true;
        }
        return text("<html>ok</html>", "text/html");
      }
    })
  ).rejects.toThrow("interrupted");
  expect(finished).toBe(true);
  expect(store.files.has(rawPageKey("capture/", "slow/index.html"))).toBe(true);
});
