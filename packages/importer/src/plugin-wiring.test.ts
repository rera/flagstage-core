import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { account, importRun, site, snapshot, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import {
  embedsPlugin,
  formsPlugin,
  paginationPlugin,
  tagsPlugin,
  PLUGINS_PATH,
  DISCOVERY_PATH,
  findRanges,
  parsePluginsFile,
  registerPlugin,
  unregisterPlugin,
  z,
  type DiscoveryReport,
  type PluginsFile
} from "@flagstage/plugins";
import { openSource, type BlobStore, type StoredObject } from "@flagstage/storage";

import {
  FIXTURE_SITE,
  FIXTURE_SPACE,
  CONTENT_TYPES,
  MockContentful,
  FIXTURE_CONTENT_TYPES,
  buildSpace,
  createPublicSite
} from "./contentful/fixtures";
import {
  contentfulImporter,
  createContentfulImporter,
  registerImporter,
  runImport,
  rediscoverFiles
} from "./index";

const TEXT = new TextDecoder();
const ENC = new TextEncoder();

const YOUTUBE = /<iframe[^>]*src="https:\/\/www\.youtube\.com\/embed\/([\w-]+)"[^>]*><\/iframe>/g;
const frame = (id: string) => `<iframe src="https://www.youtube.com/embed/${id}"></iframe>`;

const seen: Array<{ importer: string; kind?: string; path: string }> = [];

function registerTestPlugins() {
  registerPlugin({
    id: "video",
    label: "Video",
    settings: z.object({ providers: z.array(z.string()).default([]) }),
    hooks: {
      discover(page, ctx) {
        seen.push({ importer: ctx.importer, kind: page.source?.kind, path: page.path });
        return findRanges(page.html, YOUTUBE).map(({ region, match }) => ({
          confidence: 0.9,
          region,
          label: "youtube",
          replacement: `<!--#embed provider="youtube" id="${match[1]}" -->`,
          config: { providers: ["youtube"] },
          evidence: `YouTube video ${match[1]} on ${page.path}.`
        }));
      }
    }
  });
}

beforeEach(() => {
  for (const id of ["embeds", "tags", "pagination", "redirects", "seo"]) unregisterPlugin(id);
});

afterEach(() => {
  registerImporter(contentfulImporter);
  unregisterPlugin("video");
  unregisterPlugin("late");
  seen.length = 0;
});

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

async function database(siteId: string, options?: unknown) {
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
  await db.insert(importRun).values({
    id: "run",
    siteId,
    sourceUrl: "https://example.test",
    status: "queued",
    ...(options ? { options } : {})
  });
  return { db, client };
}

async function source(
  store: ReturnType<typeof memoryStore>,
  snapshotId: string,
  siteId: string,
  path: string
) {
  const object = await (await openSource(store, `snapshots/${siteId}/${snapshotId}/`)).get(path);
  return object ? TEXT.decode(object.body) : null;
}

async function stored(store: ReturnType<typeof memoryStore>, snapshotId: string, siteId: string) {
  const plugins = await source(store, snapshotId, siteId, PLUGINS_PATH);
  const discovery = await source(store, snapshotId, siteId, DISCOVERY_PATH);
  return {
    plugins: plugins ? parsePluginsFile(plugins) : null,
    discovery: discovery ? (JSON.parse(discovery) as DiscoveryReport) : null
  };
}

const page = (body: string) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

describe("importer to plugin wiring", () => {
  it("hands a WordPress site's widgets to a plugin, with the post data for each page", async () => {
    registerTestPlugins();
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const origin = `http://127.0.0.1:${request.socket.localPort ?? 0}`;
      const send = (body: string, type: string) => {
        response.setHeader("content-type", type);
        response.end(body);
      };
      if (url.pathname === "/wp-json") return send('{"namespaces":["wp/v2"]}', "application/json");
      if (url.pathname === "/wp-sitemap.xml") {
        return send(`<urlset><url><loc>${origin}/hello/</loc></url></urlset>`, "application/xml");
      }
      if (url.pathname === "/wp-json/wp/v2/posts") {
        return send(JSON.stringify([{ id: 7, link: `${origin}/hello/` }]), "application/json");
      }
      if (url.pathname === "/wp-json/wp/v2/pages") return send("[]", "application/json");
      if (url.pathname === "/" || url.pathname === "/hello" || url.pathname === "/hello/") {
        return send(page(`<p>wp</p>${frame("wp-video")}`), "text/html");
      }
      response.writeHead(404);
      response.end("missing");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const { db, client } = await database("wp");
    try {
      const store = memoryStore();
      const result = await runImport({
        db,
        store,
        siteId: "wp",
        importRunId: "run",
        sourceUrl: origin,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 1 },
        source: "wordpress",
        fetchPage: async (url) => {
          const response = await fetch(url);
          return {
            status: response.status,
            body: new Uint8Array(await response.arrayBuffer()),
            contentType: response.headers.get("content-type") ?? ""
          };
        }
      });
      expect(result.snapshotId).toBeTruthy();
      const id = result.snapshotId ?? "";
      expect(await source(store, id, "wp", "hello/index.html")).toContain(
        '<!--#embed provider="youtube" id="wp-video" -->'
      );
      expect(await source(store, id, "wp", "index.html")).not.toContain("<iframe");
      const { plugins, discovery } = await stored(store, id, "wp");
      expect(plugins?.plugins.video).toEqual({
        enabled: true,
        settings: { providers: ["youtube"] },
        source: "import"
      });
      expect(discovery?.importer).toBe("wordpress");
      expect(discovery?.accepted.length).toBeGreaterThanOrEqual(2);
      expect(seen.find((entry) => entry.path === "hello/index.html")).toMatchObject({
        importer: "wordpress",
        kind: "wordpress.post"
      });
      const row = (await db.select().from(importRun).where(eq(importRun.id, "run")))[0];
      const claims = (row?.fidelityReport as { pluginClaims?: Array<{ plugin: string }> })
        .pluginClaims;
      expect(claims?.every((claim) => claim.plugin === "video")).toBe(true);
      expect(claims?.length).toBeGreaterThanOrEqual(2);
    } finally {
      await client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does the same for the public crawl, which has only HTML", async () => {
    registerTestPlugins();
    const { db, client } = await database("pub");
    try {
      const store = memoryStore();
      const answers: Record<string, string> = {
        "/robots.txt": "User-agent: *\nAllow: /",
        "/": page(`<a href="/watch">w</a>`),
        "/watch": page(`<p>public</p>${frame("pub-video")}`)
      };
      const result = await runImport({
        db,
        store,
        siteId: "pub",
        importRunId: "run",
        sourceUrl: "https://example.test",
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        fetchPage: async (url) => {
          const body = answers[new URL(url).pathname];
          return body === undefined
            ? { status: 404, body: new Uint8Array(), contentType: "text/plain" }
            : { status: 200, body: ENC.encode(body), contentType: "text/html" };
        }
      });
      const id = result.snapshotId ?? "";
      expect(await source(store, id, "pub", "watch/index.html")).toContain('id="pub-video" -->');
      expect((await stored(store, id, "pub")).plugins?.plugins.video?.source).toBe("import");
      expect(seen.every((entry) => entry.importer === "public")).toBe(true);
      expect(seen.every((entry) => entry.kind === undefined)).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("hands a crawled search form to the Search plugin instead of removing it", async () => {
    const { db, client } = await database("srch");
    try {
      const store = memoryStore();
      const form = `<form role="search" action="/search" method="get"><input type="search" name="q" placeholder="Find a page"></form>`;
      const result = await runImport({
        db,
        store,
        siteId: "srch",
        importRunId: "run",
        sourceUrl: "https://example.test",
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 1 },
        source: "public",
        fetchPage: async (url) => {
          const path = new URL(url).pathname;
          return path === "/"
            ? {
                status: 200,
                body: ENC.encode(page(`<h1>Home</h1>${form}`)),
                contentType: "text/html"
              }
            : { status: 404, body: new Uint8Array(), contentType: "text/plain" };
        }
      });
      const id = result.snapshotId ?? "";
      const home = (await source(store, id, "srch", "index.html")) ?? "";
      expect(home).toContain("<!--#search -->");
      expect(home).not.toContain("<form");
      expect((await stored(store, id, "srch")).plugins?.plugins.search).toEqual({
        enabled: true,
        settings: { placeholder: "Find a page" },
        source: "import"
      });
    } finally {
      await client.close();
    }
  });

  it("does the same for the Contentful importer: a player, a form, and a list of links are claimed, and what no plugin takes is reported", async () => {
    registerTestPlugins();
    for (const plugin of [embedsPlugin, formsPlugin, paginationPlugin, tagsPlugin]) {
      registerPlugin(plugin as unknown as Parameters<typeof registerPlugin>[0]);
    }
    const space = buildSpace({ stories: 4 });
    const social = CONTENT_TYPES.find((type) => type.sys.id === "socialEmbed");
    const [title, provider] = social?.fields ?? [];
    if (!social || !title || !provider) throw new Error("The fixture lost its embed type.");
    space.contentTypes.push(
      {
        ...social,
        sys: { ...social.sys, id: "videoEmbed" },
        fields: [title, provider, { ...title, id: "id", name: "id" }]
      },
      { ...social, sys: { ...social.sys, id: "leadForm" }, fields: [title] }
    );
    const fieldsOf = (fields: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { "en-US": value }]));
    const [template] = space.entries;
    if (!template) throw new Error("The fixture has no entries.");
    const entry = (id: string, type: string, fields: Record<string, unknown>) =>
      ({
        sys: {
          ...template.sys,
          id,
          contentType: { sys: { type: "Link", linkType: "ContentType", id: type } }
        },
        fields: fieldsOf(fields)
      }) as typeof template;
    space.entries.push(
      entry("video1", "videoEmbed", {
        title: "Venue tour",
        provider: "YouTube",
        id: "dQw4w9WgXcQ"
      }),
      entry("form1", "leadForm", { title: "Newsletter" })
    );
    const story = space.entries.find((item) => item.sys.id === "story0001");
    const body = (story?.fields.body as Record<string, { content: unknown[] }> | undefined)?.[
      "en-US"
    ];
    for (const id of ["video1", "form1"]) {
      body?.content.push({
        nodeType: "embedded-entry-block",
        data: { target: { sys: { type: "Link", linkType: "Entry", id } } },
        content: []
      });
    }
    const mock = new MockContentful(space);
    const publicSite = createPublicSite(space);
    registerImporter(
      createContentfulImporter({
        fetch: mock.fetch,
        sleep: async () => undefined,
        hostIntervalMs: 0
      })
    );
    const { db, client } = await database("cf");
    try {
      const store = memoryStore();
      const run = await runImport({
        db,
        store,
        siteId: "cf",
        importRunId: "run",
        sourceUrl: FIXTURE_SITE,
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 1 },
        source: "contentful",
        config: { spaceId: FIXTURE_SPACE, contentTypes: FIXTURE_CONTENT_TYPES },
        secrets: { accessToken: mock.token },
        fetchPage: publicSite.fetchPage
      });
      const id = run.snapshotId ?? "";
      expect(id).toBeTruthy();
      const first = await source(
        store,
        id,
        "cf",
        "story/maple-grove-holds-off-the-field-at-lakeside-1/index.html"
      );
      expect(first).toContain(
        '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Venue tour" -->'
      );
      expect(first).not.toContain('data-flagstage-area="video:video1"');
      expect(first).toContain('data-flagstage-area="form:form1"');

      const { plugins, discovery } = await stored(store, id, "cf");
      expect(plugins?.plugins.embeds).toEqual({ enabled: true, settings: {}, source: "import" });
      expect(plugins?.plugins.pagination?.enabled).toBe(true);
      expect(plugins?.plugins.forms?.enabled).toBe(true);
      expect(discovery?.importer).toBe("contentful");
      const claimed = (label: string) =>
        discovery?.accepted.filter((claim) => claim.label === label) ?? [];
      expect(claimed("youtube")).toHaveLength(1);
      expect(claimed("form-area")).toHaveLength(1);
      expect(claimed("list-area").length).toBeGreaterThan(0);
      expect(
        seen.some(
          (entry) =>
            entry.importer === "contentful" &&
            entry.kind === "contentful.entry" &&
            entry.path.startsWith("story/")
        )
      ).toBe(true);

      const row = (await db.select().from(importRun).where(eq(importRun.id, "run")))[0];
      const left = (
        row?.fidelityReport as { plugins?: Array<{ kind: string; detail: string }> }
      ).plugins?.filter((item) => /^No plugin took/.test(item.detail));
      expect(left?.map((item) => item.kind).sort()).toEqual(["promo"]);
      const tagSettings = plugins?.plugins.tags?.settings as
        { customTags?: Array<{ src?: string; consent?: string }> } | undefined;
      expect(plugins?.plugins.tags?.enabled).toBe(true);
      expect(tagSettings?.customTags?.map((tag) => tag.src)).toEqual([
        expect.stringContaining("embedsocial")
      ]);
    } finally {
      await client.close();
    }
  });

  it("reads a sample size from the run options and still replaces every page for a replacing plugin", async () => {
    registerTestPlugins();
    const { db, client } = await database("sample", { discovery: { sample: 2 } });
    try {
      const store = memoryStore();
      const pages = Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [`/p${i}`, page(`<p>${i}</p>${frame(`v${i}`)}`)])
      );
      const links = Object.keys(pages)
        .map((path) => `<a href="${path}">x</a>`)
        .join("");
      const answers: Record<string, string> = {
        "/robots.txt": "User-agent: *\nAllow: /",
        "/": page(links),
        ...pages
      };
      const run = await runImport({
        db,
        store,
        siteId: "sample",
        importRunId: "run",
        sourceUrl: "https://example.test",
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 2 },
        source: "public",
        fetchPage: async (url) => {
          const body = answers[new URL(url).pathname];
          return body === undefined
            ? { status: 404, body: new Uint8Array(), contentType: "text/plain" }
            : { status: 200, body: ENC.encode(body), contentType: "text/html" };
        }
      });
      const id = run.snapshotId ?? "";
      const { discovery } = await stored(store, id, "sample");
      expect(discovery?.pages.sampled).toBe(true);
      expect(discovery?.pages.scanned).toBe(9);
      for (let i = 0; i < 8; i += 1) {
        expect(await source(store, id, "sample", `p${i}/index.html`)).toContain(`id="v${i}" -->`);
      }
    } finally {
      await client.close();
    }
  });

  it("keeps a person's plugin settings on a re-import", async () => {
    registerTestPlugins();
    const existing: PluginsFile = {
      version: 1,
      plugins: { video: { enabled: true, settings: { providers: ["vimeo"] }, source: "manual" } }
    };
    const { db, client } = await database("again");
    try {
      const store = memoryStore();
      await store.put(
        `snapshots/again/prior/src/${PLUGINS_PATH}`,
        ENC.encode(`${JSON.stringify(existing)}\n`),
        "application/json"
      );
      await db.insert(snapshot).values({
        id: "prior",
        siteId: "again",
        kind: "import",
        storagePrefix: "snapshots/again/prior/"
      });
      await db.update(site).set({ draftSnapshotId: "prior" }).where(eq(site.id, "again"));
      registerImporter({
        id: "again-source",
        label: "Again",
        detect: () => null,
        run: async () => ({
          pages: [
            {
              path: "index.html",
              body: ENC.encode(page(frame("again-video"))),
              contentType: "text/html"
            }
          ],
          assets: [],
          redirects: [],
          forms: [],
          report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
          stats: { pages: 1, assets: 0, pagesFound: 1, pagesDone: 1, skipped: [] }
        })
      });
      const run = await runImport({
        db,
        store,
        siteId: "again",
        importRunId: "run",
        sourceUrl: "https://example.test",
        appOrigin: "https://app.example.com",
        caps: { maxDepth: 1 },
        source: "again-source"
      });
      const id = run.snapshotId ?? "";
      const { plugins, discovery } = await stored(store, id, "again");
      expect(plugins?.plugins.video?.settings).toEqual({ providers: ["vimeo"] });
      expect(discovery?.keptManual).toEqual(["video"]);
      expect(await source(store, id, "again", "index.html")).toContain('id="again-video" -->');
    } finally {
      await client.close();
    }
  });
});

describe("rediscoverFiles", () => {
  const files = (extra: Record<string, string> = {}) =>
    new Map<string, Uint8Array>(
      Object.entries({
        "index.html": page(`<div class="board"></div>${frame("x")}`),
        "other/index.html": page("<p>plain</p>"),
        ...extra
      }).map(([path, text]) => [path, ENC.encode(text)])
    );

  it("lets a plugin added after the import find what an earlier run could not", () => {
    registerTestPlugins();
    const first = rediscoverFiles(files(), { importer: "public" });
    const afterFirst = files();
    for (const [path, body] of first.changes) afterFirst.set(path, body);
    expect(parsePluginsFile(TEXT.decode(afterFirst.get(PLUGINS_PATH)))).toMatchObject({
      plugins: { video: { enabled: true } }
    });
    expect(first.report.learned).toContain("video");

    registerPlugin({
      id: "late",
      label: "Late",
      settings: z.object({ selector: z.string().default("") }),
      hooks: {
        discover: (found) =>
          found.html.includes('class="board"')
            ? { confidence: 0.8, config: { selector: ".board" } }
            : null
      }
    });
    const second = rediscoverFiles(afterFirst, { importer: "public" });
    expect(second.report.learned).toEqual(["late"]);
    for (const [path, body] of second.changes) afterFirst.set(path, body);
    const config = parsePluginsFile(TEXT.decode(afterFirst.get(PLUGINS_PATH)));
    expect(config.plugins.late?.settings).toEqual({ selector: ".board" });
    expect(config.plugins.video).toBeTruthy();
  });

  it("changes only the report the second time, when nothing is new", () => {
    registerTestPlugins();
    const first = rediscoverFiles(files(), { importer: "public" });
    const stable = files();
    for (const [path, body] of first.changes) stable.set(path, body);
    const again = rediscoverFiles(stable, { importer: "public" });
    expect([...again.changes.keys()]).toEqual([DISCOVERY_PATH]);
    expect(again.report.learned).toEqual([]);
  });
});
