import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, importRun, site, snapshot, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import {
  ASSET_MAP_PATH,
  PLUGINS_PATH,
  parseAssetMap,
  parsePluginsFile,
  parseVariantKey,
  serializeAssetMap,
  variantsIn
} from "@flagstage/plugins";
import {
  outputObjectKey,
  readOutputManifest,
  readSourceFiles,
  type BlobStore,
  type StoredObject
} from "@flagstage/storage";

import { hostedPath, rehostAssets } from "./assets";
import { discoverForImport, runImport } from "./index";
import { harness } from "./contentful/fixtures/harness";
import type { Fetched } from "./types";

const ENC = new TextEncoder();
const TEXT = new TextDecoder();

function png(width: number, height: number, tag: number): Uint8Array {
  const out = new Uint8Array(34);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(out.buffer).setUint32(16, width);
  new DataView(out.buffer).setUint32(20, height);
  out[33] = tag;
  return out;
}

function memoryStore(): BlobStore {
  const files = new Map<string, StoredObject>();
  return {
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

async function database(siteId: string, options: unknown) {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0014_import_run_task.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0005_importer_settings.sql",
    "0007_snapshot_bytes.sql",
    "0008_import_caps.sql",
    "0013_import_task_sizing.sql",
    "0018_import_host_interval.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) await client.exec(statement.trim());
    }
  }
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  await db.insert(account).values({ id: "acct", name: "Acct", slug: "acct" });
  await db.insert(site).values({
    id: siteId,
    accountId: "acct",
    name: "Fixture",
    slug: siteId,
    sourceUrl: "https://example.test",
    status: "importing"
  });
  const queue = (id: string) =>
    db.insert(importRun).values({
      id,
      siteId,
      sourceUrl: "https://example.test",
      status: "queued",
      options: options as never
    });
  await queue("run");
  return { db, client, queue };
}

const page = (body: string) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

const CDN = "https://cdn.example.net/wp-content/a.png";
const LOCAL_PNG = png(40, 30, 1);

/** An imported site with one picture on another host and one on its own host. */
function sourceSite(origin: string) {
  const requests: string[] = [];
  const answers: Record<string, { body: string | Uint8Array; type: string }> = {
    [`${origin}/robots.txt`]: { body: "User-agent: *\nAllow: /", type: "text/plain" },
    [`${origin}/wp-json`]: { body: '{"namespaces":["wp/v2"]}', type: "application/json" },
    [`${origin}/wp-sitemap.xml`]: {
      body: `<urlset><url><loc>${origin}/hello/</loc></url></urlset>`,
      type: "application/xml"
    },
    [`${origin}/wp-json/wp/v2/posts`]: {
      body: JSON.stringify([{ id: 7, link: `${origin}/hello/` }]),
      type: "application/json"
    },
    [`${origin}/wp-json/wp/v2/pages`]: { body: "[]", type: "application/json" },
    [`${origin}/`]: {
      body: page(`<a href="/hello/">hello</a><img src="${CDN}" alt="Home photo">`),
      type: "text/html"
    },
    [`${origin}/hello/`]: {
      body: page(
        `<p>Hi</p><img src="${CDN}" alt="A photo"><figure><img src="/wp-content/uploads/local.png" alt="Local"><figcaption>Caption</figcaption></figure>`
      ),
      type: "text/html"
    },
    [`${origin}/wp-content/uploads/local.png`]: { body: LOCAL_PNG, type: "image/png" },
    [CDN]: { body: png(1200, 800, 2), type: "image/png" }
  };
  const fetchPage = async (url: string): Promise<Fetched> => {
    requests.push(url);
    const full = new URL(url).toString();
    const hit = answers[full] ?? answers[`${full}/`];
    if (!hit) return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
    return {
      status: 200,
      body: typeof hit.body === "string" ? ENC.encode(hit.body) : hit.body,
      contentType: hit.type
    };
  };
  return { fetchPage, requests };
}

describe("the same asset pipeline for every importer", () => {
  it.each(["wordpress", "public"])(
    "an import through the %s importer leaves no reference to the old host, and a re-import downloads nothing",
    async (source) => {
      const origin = "https://example.test";
      const { db, client, queue } = await database("imgs", {
        assets: { hosts: ["cdn.example.net"] }
      });
      try {
        const store = memoryStore();
        const input = {
          db,
          store,
          siteId: "imgs",
          sourceUrl: origin,
          appOrigin: "https://app.example.com",
          caps: { maxDepth: 2 },
          source
        };
        const first = sourceSite(origin);
        const run = await runImport({ ...input, importRunId: "run", fetchPage: first.fetchPage });
        expect(run.snapshotId).toBeTruthy();
        const row = (await db.select().from(snapshot).where(eq(snapshot.siteId, "imgs")))[0];
        const files = await readSourceFiles(store, row?.storagePrefix ?? "");
        const text = (path: string) => TEXT.decode(files.get(path) ?? new Uint8Array());

        for (const [path, body] of files) {
          if (path === ASSET_MAP_PATH || !/\.(?:html|json|css|xml|md)$/.test(path)) continue;
          expect(TEXT.decode(body), path).not.toContain("cdn.example.net");
        }
        const hosted = hostedPath(CDN);
        expect(files.has(hosted)).toBe(true);
        expect(text("hello/index.html")).toContain(`src="/${hosted}"`);
        expect(text("hello/index.html")).toContain("<figcaption>Caption</figcaption>");

        const map = parseAssetMap(text(ASSET_MAP_PATH));
        expect(map.urls[CDN]).toBe(`/${hosted}`);
        expect(map.files[`/${hosted}`]).toMatchObject({ width: 1200, height: 800 });
        expect(map.files["/wp-content/uploads/local.png"]).toMatchObject({ width: 40, height: 30 });
        expect(parsePluginsFile(text(PLUGINS_PATH)).plugins.images).toMatchObject({
          enabled: true,
          source: "import"
        });

        const hello = text("hello/index.html");
        expect(hello).toContain(`src="/${hosted}" alt="A photo" width="1200" height="800"`);
        expect(hello).toMatch(
          /<picture><source type="image\/avif" srcset="\/assets\/img\/[0-9a-f]{16}-480-q75\.avif 480w/
        );
        expect(hello).toContain('sizes="(min-width: 960px) 960px, 100vw"');
        expect(hello).toMatch(
          /<img src="\/wp-content\/uploads\/local.png" alt="Local" width="40" height="30" loading="lazy" decoding="async">/
        );
        expect(text("index.html")).toMatch(/<picture>[\s\S]*alt="Home photo"/);

        await queue("run2");
        const second = sourceSite(origin);
        await runImport({ ...input, importRunId: "run2", fetchPage: second.fetchPage });
        expect(second.requests.filter((url) => url.startsWith("https://cdn.example.net"))).toEqual(
          []
        );
        const latest = (await db.select().from(snapshot).where(eq(snapshot.siteId, "imgs")))
          .map((item) => item.storagePrefix)
          .filter((prefix) => prefix !== row?.storagePrefix)[0];
        const again = await readSourceFiles(store, latest ?? "");
        expect(again.has(hosted)).toBe(true);
        expect(TEXT.decode(again.get("hello/index.html") ?? new Uint8Array())).toContain(
          `src="/${hosted}"`
        );
      } finally {
        await client.close();
      }
    },
    60_000
  );

  it("publishes an imported site with no responsive images as srcset, sizes, dimensions, and modern formats", async () => {
    const origin = "https://example.test";
    const photo = (width: number, height: number, shade: number) =>
      sharp({
        create: { width, height, channels: 3, background: { r: shade, g: 90, b: 140 } }
      })
        .jpeg()
        .toBuffer();
    const alpha = new Uint8Array(await photo(1000, 600, 40));
    const beta = new Uint8Array(await photo(800, 500, 80));
    const small = new Uint8Array(await photo(480, 300, 120));
    const medium = new Uint8Array(await photo(960, 600, 121));
    const answers: Record<string, { body: string | Uint8Array; type: string }> = {
      [`${origin}/robots.txt`]: { body: "User-agent: *\nAllow: /", type: "text/plain" },
      [`${origin}/sitemap.xml`]: {
        body: `<urlset><url><loc>${origin}/</loc></url><url><loc>${origin}/about/</loc></url></urlset>`,
        type: "application/xml"
      },
      [`${origin}/`]: {
        body: page(
          `<a href="/about/">about</a><h1>Home</h1><img src="/photos/alpha.jpg" alt="Alpha"><img src="/photos/beta.jpg" alt="Beta"><img src="/photos/alpha.jpg" alt="Alpha again">`
        ),
        type: "text/html"
      },
      [`${origin}/about/`]: {
        body: page(
          `<p>About</p><img src="/photos/medium.jpg" srcset="/photos/small.jpg 480w, /photos/medium.jpg 960w" sizes="100vw" alt="Already responsive">`
        ),
        type: "text/html"
      },
      [`${origin}/photos/alpha.jpg`]: { body: alpha, type: "image/jpeg" },
      [`${origin}/photos/beta.jpg`]: { body: beta, type: "image/jpeg" },
      [`${origin}/photos/small.jpg`]: { body: small, type: "image/jpeg" },
      [`${origin}/photos/medium.jpg`]: { body: medium, type: "image/jpeg" }
    };
    const fetchPage = async (url: string): Promise<Fetched> => {
      const full = new URL(url).toString();
      const hit = answers[full] ?? answers[`${full}/`];
      if (!hit) return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
      return {
        status: 200,
        body: typeof hit.body === "string" ? ENC.encode(hit.body) : hit.body,
        contentType: hit.type
      };
    };
    const { db, client } = await database("plain", {});
    try {
      const store = memoryStore();
      const run = await runImport({
        db,
        store,
        siteId: "plain",
        importRunId: "run",
        sourceUrl: origin,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        fetchPage
      });
      expect(run.snapshotId).toBeTruthy();
      const row = (await db.select().from(snapshot).where(eq(snapshot.siteId, "plain")))[0];
      const prefix = row?.storagePrefix ?? "";
      const files = await readSourceFiles(store, prefix);
      const source = TEXT.decode(files.get("index.html") ?? new Uint8Array());
      expect(source).toContain(
        '<img src="/photos/alpha.jpg" alt="Alpha" width="1000" height="600"'
      );

      const output = await readOutputManifest(store, prefix);
      expect(output).not.toBeNull();
      const read = async (key: string) => {
        const object = await store.get(outputObjectKey(prefix, output as never, key));
        return TEXT.decode(object?.body ?? new Uint8Array());
      };
      const home = await read("index.html");
      expect(home).toMatch(/<picture><source type="image\/avif" srcset="[^"]*480w[^"]*1000w"/);
      expect(home).toContain('<source type="image/webp" srcset="');
      expect(home).toMatch(
        /<img src="\/photos\/alpha.jpg" alt="Alpha" width="1000" height="600" srcset="/
      );
      expect(home).toContain('sizes="(min-width: 960px) 960px, 100vw"');
      const tags = home.match(/<img\b[^>]*>/g) ?? [];
      expect(tags).toHaveLength(3);
      expect(tags[0]).not.toContain("loading=");
      expect(tags[1]).toContain('loading="lazy"');
      expect(tags[2]).toContain('loading="lazy"');

      const about = await read("about/index.html");
      expect(about).toContain(
        '<img src="/photos/medium.jpg" srcset="/photos/small.jpg 480w, /photos/medium.jpg 960w" sizes="100vw" alt="Already responsive"'
      );
      expect(about).toMatch(
        /<source type="image\/avif" srcset="[^"]*480w, [^"]*960w" sizes="100vw">/
      );

      for (const html of [home, about]) {
        for (const key of variantsIn(html).keys()) {
          const body = await store.get(outputObjectKey(prefix, output as never, key));
          expect(body, key).not.toBeNull();
          expect((await sharp(Buffer.from(body?.body ?? new Uint8Array())).metadata()).width).toBe(
            parseVariantKey(key)?.width
          );
        }
      }
    } finally {
      await client.close();
    }
  }, 60_000);

  it("still pulls out a shared sidebar with an image when pages have different numbers of images", async () => {
    const origin = "https://example.test";
    const badge = new Uint8Array(
      await sharp({ create: { width: 400, height: 400, channels: 3, background: "#225588" } })
        .jpeg()
        .toBuffer()
    );
    const hero = new Uint8Array(
      await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#885522" } })
        .jpeg()
        .toBuffer()
    );
    const sidebar =
      '<aside class="sidebar"><h2>About the harbor club</h2><p>We sail every weekend from the north dock, all year round.</p><a href="/join/">Join</a> <a href="/events/">Events</a> <a href="/contact/">Contact</a><img src="/photos/badge.jpg" alt="Club badge"></aside>';
    const withSidebar = (main: string) =>
      `<!doctype html><html><head><title>Harbor club</title></head><body><main>${main}</main>${sidebar}</body></html>`;
    const paths = ["/", "/join/", "/events/", "/contact/"];
    const answers: Record<string, { body: string | Uint8Array; type: string }> = {
      [`${origin}/robots.txt`]: { body: "User-agent: *\nAllow: /", type: "text/plain" },
      [`${origin}/sitemap.xml`]: {
        body: `<urlset>${paths.map((path) => `<url><loc>${origin}${path}</loc></url>`).join("")}</urlset>`,
        type: "application/xml"
      },
      [`${origin}/`]: {
        body: withSidebar('<h1>Home</h1><img src="/photos/hero.jpg" alt="Hero">'),
        type: "text/html"
      },
      [`${origin}/join/`]: { body: withSidebar("<h1>Join</h1><p>Forms.</p>"), type: "text/html" },
      [`${origin}/events/`]: {
        body: withSidebar('<h1>Events</h1><img src="/photos/hero.jpg" alt="Regatta">'),
        type: "text/html"
      },
      [`${origin}/contact/`]: {
        body: withSidebar("<h1>Contact</h1><p>Write to us.</p>"),
        type: "text/html"
      },
      [`${origin}/photos/badge.jpg`]: { body: badge, type: "image/jpeg" },
      [`${origin}/photos/hero.jpg`]: { body: hero, type: "image/jpeg" }
    };
    const fetchPage = async (url: string): Promise<Fetched> => {
      const full = new URL(url).toString();
      const hit = answers[full] ?? answers[`${full}/`];
      if (!hit) return { status: 404, body: new Uint8Array(), contentType: "text/plain" };
      return {
        status: 200,
        body: typeof hit.body === "string" ? ENC.encode(hit.body) : hit.body,
        contentType: hit.type
      };
    };
    const { db, client } = await database("sidebar", {});
    try {
      const store = memoryStore();
      await runImport({
        db,
        store,
        siteId: "sidebar",
        importRunId: "run",
        sourceUrl: origin,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        fetchPage
      });
      const row = (await db.select().from(snapshot).where(eq(snapshot.siteId, "sidebar")))[0];
      const files = await readSourceFiles(store, row?.storagePrefix ?? "");
      const fragments = [...files.entries()].filter(
        ([path, body]) => path.startsWith("_inc/") && TEXT.decode(body).includes("Club badge")
      );
      expect(fragments).toHaveLength(1);
      const [fragmentPath, fragment] = fragments[0] ?? ["", new Uint8Array()];
      expect(TEXT.decode(fragment)).toMatch(/alt="Club badge" width="400" height="400"/);
      for (const path of [
        "index.html",
        "join/index.html",
        "events/index.html",
        "contact/index.html"
      ]) {
        const html = TEXT.decode(files.get(path) ?? new Uint8Array());
        expect(html, path).not.toContain("Club badge");
        expect(html, path).toContain(`<!--#include virtual="/${fragmentPath}"`);
      }
    } finally {
      await client.close();
    }
  }, 60_000);

  it("takes the host from the Images plugin settings the site already has", async () => {
    const origin = "https://example.test";
    const { db, client } = await database("conf", {});
    try {
      const net = sourceSite(origin);
      const store = memoryStore();
      const result = await runImport({
        db,
        store,
        siteId: "conf",
        importRunId: "run",
        sourceUrl: origin,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        existingPlugins: {
          version: 1,
          plugins: {
            images: {
              enabled: true,
              settings: { rehostHosts: ["cdn.example.net"] },
              source: "manual"
            }
          }
        },
        fetchPage: net.fetchPage
      });
      expect(result.snapshotId).toBeTruthy();
      expect(net.requests).toContain(CDN);
    } finally {
      await client.close();
    }
  });

  it("copies an image from another host without the host being named", async () => {
    const origin = "https://example.test";
    const { db, client } = await database("any", {});
    try {
      const net = sourceSite(origin);
      const store = memoryStore();
      const run = await runImport({
        db,
        store,
        siteId: "any",
        importRunId: "run",
        sourceUrl: origin,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        fetchPage: net.fetchPage
      });
      expect(net.requests).toContain(CDN);
      const row = (await db.select().from(snapshot).where(eq(snapshot.siteId, "any")))[0];
      expect(run.snapshotId).toBe(row?.id);
      const files = await readSourceFiles(store, row?.storagePrefix ?? "");
      expect(files.has(hostedPath(CDN, "image/png"))).toBe(true);
      expect(TEXT.decode(files.get("hello/index.html") ?? new Uint8Array())).not.toContain(
        "cdn.example.net"
      );
    } finally {
      await client.close();
    }
  });

  it("downloads media while the crawl runs, so an address that expires soon is still good", async () => {
    const origin = "https://example.test";
    const { db, client } = await database("fresh", {});
    try {
      const net = sourceSite(origin);
      const store = memoryStore();
      const fetchPage = async (url: string): Promise<Fetched> => {
        const expired = net.requests.includes(`${origin}/hello`);
        if (url === CDN && expired) {
          net.requests.push(url);
          return { status: 403, body: new Uint8Array(), contentType: "text/plain" };
        }
        return net.fetchPage(url);
      };
      await runImport({
        db,
        store,
        siteId: "fresh",
        importRunId: "run",
        sourceUrl: origin,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        fetchPage
      });
      expect(net.requests.filter((url) => url === CDN)).toHaveLength(1);
      expect(net.requests.indexOf(CDN)).toBeLessThan(net.requests.indexOf(`${origin}/hello`));
      const row = (await db.select().from(snapshot).where(eq(snapshot.siteId, "fresh")))[0];
      const files = await readSourceFiles(store, row?.storagePrefix ?? "");
      expect(files.has(hostedPath(CDN, "image/png"))).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("keeps an image on a skipped host and the report says so", async () => {
    const origin = "https://example.test";
    const { db, client } = await database("keep", {});
    try {
      const net = sourceSite(origin);
      const store = memoryStore();
      await runImport({
        db,
        store,
        siteId: "keep",
        importRunId: "run",
        sourceUrl: origin,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        existingPlugins: {
          version: 1,
          plugins: {
            images: {
              enabled: true,
              settings: { skipHosts: ["cdn.example.net"] },
              source: "manual"
            }
          }
        },
        fetchPage: net.fetchPage
      });
      expect(net.requests).not.toContain(CDN);
      const row = (await db.select().from(importRun).where(eq(importRun.id, "run")))[0];
      const claims = (row?.fidelityReport as { pluginClaims?: Array<{ evidence?: string }> })
        .pluginClaims;
      expect(claims?.some((claim) => /cdn\.example\.net/.test(claim.evidence ?? ""))).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("takes Contentful's rehosted and linked assets through the same map and the same plugin", async () => {
    const { run, site: publicSite } = harness({ space: { stories: 4 } });
    const rehosted = await run({ sampleLimit: 4 });
    const fetchPage = publicSite.fetchPage;
    const out = await rehostAssets(rehosted, { hosts: [], fetchPage, maxAssets: 1000 });
    const map = parseAssetMap(
      TEXT.decode(
        out.result.pages.find((file) => file.path === ASSET_MAP_PATH)?.body ?? new Uint8Array()
      )
    );
    expect(Object.keys(map.urls).length).toBeGreaterThan(0);
    for (const [from, to] of Object.entries(map.urls)) {
      if (from.includes("ctfassets.net")) expect(to).toMatch(/^\/assets\/contentful\//);
    }
    expect(serializeAssetMap(map)).toContain("assets/contentful/asset001/hero-1.jpg");
    const found = discoverForImport(out.result, { importer: "contentful" });
    expect(
      parsePluginsFile(
        TEXT.decode(
          found.result.pages.find((file) => file.path === PLUGINS_PATH)?.body ?? new Uint8Array()
        )
      ).plugins.images?.enabled
    ).toBe(true);

    const linked = await harness({ space: { stories: 3 } }).run({ assets: "link" });
    const linkedFound = discoverForImport(linked, { importer: "contentful" });
    expect(linkedFound.report.accepted.some((claim) => claim.plugin === "images")).toBe(true);
  });
});
