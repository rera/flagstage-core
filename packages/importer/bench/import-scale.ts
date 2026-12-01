/**
 * Import and first-publish scale benchmark.
 *
 * Measures how the import pipeline (crawl, hydrate, rehost, discover, extract,
 * store) and the first full publish of the imported snapshot behave on a site
 * of about 20,000 pages. Everything runs against a synthetic site served from
 * this machine. It never reaches a real site, and it refuses to run in CI.
 *
 * This is not part of `pnpm test`. Run it by hand:
 *
 *   pnpm bench:import-scale
 *   pnpm bench:import-scale --pages 2000 --scenarios import,publish
 *
 * Scenarios (`--scenarios`, comma separated, default all):
 *   import      crawl, hydrate, rehost, discover, extract, html steps, scaffold, store
 *               (one process, the way the import task runs them), then the same run
 *               through `runImport` as a cross-check.
 *   publish     `approveImport` on the stored snapshot, pinned to one CPU like the web task.
 *   throughput  crawl rate against the local server at several host intervals.
 *   render      browser-mode page time and Chromium memory for quiet and busy pages.
 *   fsstore     put cost of the `fs` storage driver as the store grows.
 *
 * Every measured phase runs in its own child process, so peak memory is that
 * process's own high-water mark. A child that dies from running out of memory
 * is reported with the stage it was in.
 *
 * Flags:
 *   --pages N            pages on the synthetic site (default 20000)
 *   --page-kb N          size of each page (default 18)
 *   --asset-kb N         size of each image (default 12)
 *   --asset-ratio R      unique local images per page (default 0.5)
 *   --remote-ratio R     images on a second host per page (default 0.1)
 *   --import-cpus N      CPUs the import child may use (default 2, the import task)
 *   --publish-cpus N     CPUs the publish child may use (default 1, the web task)
 *   --import-node-args S extra node flags for the import child, such as --max-old-space-size=2048
 *   --publish-node-args S  the same for the publish child
 *   --throughput-pages N pages per throughput run (default 400)
 *   --render-pages N     pages per render run (default 16)
 *   --workdir DIR        scratch directory (default a new one under the system temp directory)
 *   --out FILE           write the full results as JSON
 *   --cgroups            run the import and publish children in memory-limited cgroups (Linux, cgroup v2,
 *                        passwordless sudo), so the kernel enforces the task's memory and Node sizes
 *                        its heap from it
 *   --import-memory S    memory limit with --cgroups for the import child (default 4G, the import task)
 *   --publish-memory S   memory limit with --cgroups for the publish child (default 2G, the web task)
 *   --e2e                also run the whole import through `runImport` as a cross-check
 *   --keep               keep the scratch directory
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";

import { getImporterSettings, updateImporterSettings, type Principal } from "@flagstage/core";
import { account, importRun, site, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";
import { ensurePlugins, sharpEncoder, type StepRunner } from "@flagstage/publish";
import {
  CountingBlobStore,
  FsBlobStore,
  contentTypeForKey,
  importPrefix,
  type BlobStore,
  type StoredObject
} from "@flagstage/storage";

import { serverCpu } from "./cpus";
import { rehostAssets } from "../src/assets";
import { addInventoryBaseline, inventoryOriginals, type OriginalInventory } from "../src/baseline";
import { deleteCapture, hydrateCaptured } from "../src/capture";
import { crawlSite } from "../src/crawl";
import { discoverForImport } from "../src/discovery";
import { explainUncertainBlocks } from "../src/explain";
import { extractSharedBlocks } from "../src/extract";
import { defaultFetch, defaultMediaFetch } from "../src/fetch-page";
import { IMPORT_HTML_STEPS, runHtmlSteps } from "../src/html-steps";
import { MediaDownloads } from "../src/media";
import { approveImport, storeImport } from "../src/persist";
import { openBrowserFetch } from "../src/browser-fetch";
import { mapSiteMetas } from "../src/site-metas";
import { scaffoldSite } from "../src/templates";
import { runImport } from "../src/run";
import type { ImportResult } from "../src/types";

const HERE = dirname(fileURLToPath(import.meta.url));
const MB = 1024 * 1024;
const ALLOW_LOCAL = { FLAGSTAGE_ALLOW_PRIVATE_FETCH: "1" };
const ADMIN: Principal = { id: "bench-admin", orgRole: "admin", memberships: [] };
const SITE_ID = "bench-site";

type Fixture = {
  pages: number;
  pageKb: number;
  assetKb: number;
  assetRatio: number;
  remoteRatio: number;
};

// ---------------------------------------------------------------------------
// Synthetic site

function prng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VOCABULARY: string[] = (() => {
  const next = prng(7);
  const words: string[] = [];
  for (let index = 0; index < 4096; index += 1) {
    const length = 3 + Math.floor(next() * 8);
    let word = "";
    for (let letter = 0; letter < length; letter += 1) {
      word += String.fromCharCode(97 + Math.floor(next() * 26));
    }
    words.push(word);
  }
  return words;
})();

function sentences(seed: number, bytes: number): string {
  const next = prng(seed);
  const out: string[] = [];
  let size = 0;
  while (size < bytes) {
    const words: string[] = [];
    const count = 8 + Math.floor(next() * 14);
    for (let index = 0; index < count; index += 1) {
      words.push(VOCABULARY[Math.floor(next() * VOCABULARY.length)] as string);
    }
    const sentence = `${words.join(" ")}.`;
    out.push(sentence);
    size += sentence.length + 1;
  }
  return out.join(" ");
}

const NAV_LINKS = Array.from(
  { length: 24 },
  (_, index) => `<li><a href="/section/area-${index}/">Area ${index}</a></li>`
).join("");

const HEADER = `<header class="site-header"><a class="brand" href="/">Acme Trails</a><nav aria-label="Primary"><ul>${NAV_LINKS}</ul></nav><form role="search" action="/search"><input name="q" type="search"><button>Search</button></form></header>`;

const FOOTER = `<footer class="site-footer"><p>Acme Trails Association. All rights reserved.</p><ul>${Array.from(
  { length: 12 },
  (_, index) => `<li><a href="/about/topic-${index}/">Topic ${index}</a></li>`
).join("")}</ul></footer>`;

function pagePath(index: number): string {
  return `/blog/post-${index}/`;
}

function imageCount(fixture: Fixture): number {
  return Math.max(1, Math.round(fixture.pages * fixture.assetRatio));
}

function pageHtml(fixture: Fixture, index: number, cdn: string): string {
  const images = imageCount(fixture);
  const first = index % images;
  const second = (index * 7 + 3) % images;
  const remote = fixture.remoteRatio > 0 && index % Math.round(1 / fixture.remoteRatio) === 0;
  const remoteImage = remote
    ? `<img src="${cdn}/cdn/photo-${Math.floor(index * fixture.remoteRatio)}.jpg" alt="Remote photo ${index}">`
    : "";
  const related = [1, 2, 3, 5, 8, 13]
    .map((step) => {
      const target = (index + step) % fixture.pages;
      return `<li><a href="${pagePath(target)}">Related post ${target}</a></li>`;
    })
    .join("");
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Post ${index} | Acme Trails</title><meta name="description" content="${sentences(index + 11, 120).slice(0, 150)}"><link rel="stylesheet" href="/static/site.css"><script src="/static/site.js" defer></script></head>`;
  const shell = `<body>${HEADER}<main><h1>Post ${index}</h1><img src="/media/img-${first}.jpg" alt="Trail ${first}"><img src="/media/img-${second}.jpg" alt="Trail ${second}">${remoteImage}`;
  const tail = `<ul class="related">${related}</ul></main>${FOOTER}</body></html>`;
  const room = Math.max(200, fixture.pageKb * 1024 - head.length - shell.length - tail.length);
  const paragraphs: string[] = [];
  let used = 0;
  let part = 0;
  while (used < room) {
    const text = sentences(index * 131 + part, Math.min(900, room - used));
    paragraphs.push(`<p>${text}</p>`);
    used += text.length + 7;
    part += 1;
  }
  return `${head}${shell}${paragraphs.join("")}${tail}`;
}

function imageBytes(fixture: Fixture, seed: number): Buffer {
  const bytes = Buffer.alloc(Math.max(16, fixture.assetKb * 1024));
  const next = prng(seed + 1000);
  for (let offset = 0; offset < Math.min(bytes.length, 256); offset += 4) {
    bytes.writeUInt32LE(Math.floor(next() * 4294967296), offset);
  }
  bytes.writeUInt32LE(seed >>> 0, 0);
  return bytes;
}

type ServerStats = { requests: number; byKind: Record<string, number>; peakInflight: number };

async function serveFixture(fixture: Fixture, latencyMs: number): Promise<void> {
  const stats: ServerStats = { requests: 0, byKind: {}, peakInflight: 0 };
  let inflight = 0;
  let cdnOrigin = "";
  let origin = "";
  const sitemapChunk = 5_000;
  const chunks = Math.ceil(fixture.pages / sitemapChunk);
  const css = `${".c{background:url(/media/bg.jpg)}".repeat(1)}${sentences(3, 20_000).replace(/\./g, ";")}`;
  const js = `/* ${sentences(4, 30_000)} */`;

  const handler: RequestListener = (request, response) => {
    stats.requests += 1;
    inflight += 1;
    stats.peakInflight = Math.max(stats.peakInflight, inflight);
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const send = (status: number, type: string, body: string | Buffer, kind: string) => {
      stats.byKind[kind] = (stats.byKind[kind] ?? 0) + 1;
      const finish = () => {
        response.writeHead(status, { "content-type": type });
        response.end(body, () => {
          inflight -= 1;
        });
      };
      if (latencyMs > 0) setTimeout(finish, latencyMs);
      else finish();
    };
    if (path === "/__stats") {
      inflight -= 1;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(stats));
      return;
    }
    if (path === "/__reset") {
      inflight -= 1;
      stats.requests = 0;
      stats.byKind = {};
      stats.peakInflight = 0;
      response.end("ok");
      return;
    }
    if (path === "/robots.txt") {
      return send(
        200,
        "text/plain",
        `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`,
        "robots"
      );
    }
    if (path === "/sitemap.xml") {
      const entries = Array.from(
        { length: chunks },
        (_, chunk) => `<sitemap><loc>${origin}/sitemap-${chunk}.xml</loc></sitemap>`
      ).join("");
      return send(
        200,
        "application/xml",
        `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</sitemapindex>`,
        "sitemap"
      );
    }
    const chunk = /^\/sitemap-(\d+)\.xml$/.exec(path);
    if (chunk) {
      const from = Number(chunk[1]) * sitemapChunk;
      const to = Math.min(fixture.pages, from + sitemapChunk);
      const entries: string[] = [];
      for (let index = from; index < to; index += 1) {
        entries.push(`<url><loc>${origin}${pagePath(index)}</loc></url>`);
      }
      return send(
        200,
        "application/xml",
        `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.join("")}</urlset>`,
        "sitemap"
      );
    }
    if (path === "/") {
      return send(
        200,
        "text/html; charset=utf-8",
        `<!doctype html><html><head><meta charset="utf-8"><title>Acme Trails</title></head><body>${HEADER}<main><h1>Acme Trails</h1><p>${sentences(1, 600)}</p><a href="${pagePath(0)}">Latest</a></main>${FOOTER}</body></html>`,
        "home"
      );
    }
    const post = /^\/blog\/post-(\d+)\/?$/.exec(path);
    if (post && Number(post[1]) < fixture.pages) {
      return send(
        200,
        "text/html; charset=utf-8",
        pageHtml(fixture, Number(post[1]), cdnOrigin),
        "page"
      );
    }
    const image = /^\/(?:media\/img|cdn\/photo)-(\d+)\.jpg$/.exec(path);
    if (image) {
      return send(200, "image/jpeg", imageBytes(fixture, Number(image[1])), "image");
    }
    if (path === "/media/bg.jpg")
      return send(200, "image/jpeg", imageBytes(fixture, 999_999), "image");
    if (path === "/static/site.css") return send(200, "text/css", css, "static");
    if (path === "/static/site.js") return send(200, "text/javascript", js, "static");
    const render = /^\/render\/(quiet|busy)\/(\d+)$/.exec(path);
    if (render) {
      const script =
        render[1] === "busy"
          ? `<script>setInterval(function(){fetch('/ping?'+Math.random())},150)</script>`
          : "";
      return send(
        200,
        "text/html; charset=utf-8",
        `<!doctype html><html><head><meta charset="utf-8"><title>Render ${render[2]}</title></head><body><h1>Render ${render[2]}</h1><p>${sentences(Number(render[2]), 6_000)}</p>${script}</body></html>`,
        `render-${render[1]}`
      );
    }
    if (path === "/ping") return send(204, "text/plain", "", "ping");
    return send(404, "text/plain", "missing", "missing");
  };

  const listen = (server: Server) =>
    new Promise<number>((done) =>
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        done(typeof address === "object" && address ? address.port : 0);
      })
    );
  const main = createServer(handler);
  const cdn = createServer(handler);
  const [port, cdnPort] = await Promise.all([listen(main), listen(cdn)]);
  origin = `http://127.0.0.1:${port}`;
  cdnOrigin = `http://127.0.0.1:${cdnPort}`;
  process.stdout.write(`@@READY ${JSON.stringify({ origin, cdn: cdnOrigin })}\n`);
  await new Promise(() => undefined);
}

// ---------------------------------------------------------------------------
// A file-backed store that behaves like S3 for cost: every call is independent
// of how many keys exist. The shipped `fs` driver is not, see the fsstore scenario.

class FileStore implements BlobStore {
  constructor(private readonly root: string) {}

  private path(key: string): string {
    return join(this.root, key);
  }

  async put(key: string, body: Uint8Array, contentType?: string): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    const type = contentType ?? contentTypeForKey(key);
    if (type !== contentTypeForKey(key)) await writeFile(`${path}.ct`, type);
    else await rm(`${path}.ct`, { force: true });
  }

  async get(key: string): Promise<StoredObject | null> {
    const path = this.path(key);
    let body: Buffer;
    try {
      body = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    let contentType = contentTypeForKey(key);
    try {
      contentType = await readFile(`${path}.ct`, "utf8");
    } catch {
      // No sidecar: the key's own type applies.
    }
    return { body, contentType };
  }

  async list(prefix: string): Promise<Array<{ key: string; size: number }>> {
    const out: Array<{ key: string; size: number }> = [];
    const start = prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "";
    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await readdir(join(this.root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const key = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(key);
        else if (!key.endsWith(".ct") && key.startsWith(prefix)) {
          out.push({ key, size: (await stat(join(this.root, key))).size });
        }
      }
    };
    await walk(start);
    return out.sort((a, b) => (a.key < b.key ? -1 : 1));
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
    await rm(`${this.path(key)}.ct`, { force: true });
  }

  async copy(fromKey: string, toKey: string, options?: { contentType?: string }): Promise<void> {
    const to = this.path(toKey);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(this.path(fromKey), to);
    let type = options?.contentType;
    if (!type) {
      try {
        type = await readFile(`${this.path(fromKey)}.ct`, "utf8");
      } catch {
        type = contentTypeForKey(fromKey);
      }
    }
    if (type !== contentTypeForKey(toKey)) await writeFile(`${to}.ct`, type);
    else await rm(`${to}.ct`, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Child-side measurement helpers

type StageRecord = {
  stage: string;
  wallMs: number;
  cpuMs: number;
  rssEndMb: number;
  rssPeakMb: number;
  /** Highest V8 heap in use at the start of a garbage collection during the stage. Set by the parent from `--trace-gc`. */
  heapPeakMb?: number;
  heapEndMb: number;
  externalEndMb: number;
  /** V8 heap in use plus external memory after a collection at the end of the stage: what the stage leaves alive. */
  liveEndMb?: number;
  loopDelayMaxMs: number;
  storeOps?: Record<string, number>;
  note?: Record<string, unknown>;
};

const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

function emit(tag: string, value: unknown): void {
  process.stdout.write(`@@${tag} ${JSON.stringify(value)}\n`);
}

function startStageRecorder(counting?: CountingBlobStore) {
  const stages: StageRecord[] = [];
  return {
    stages,
    async stage<T>(name: string, work: () => Promise<T>, note?: () => Record<string, unknown>) {
      emit("GCPAUSE", 1);
      globalThis.gc?.();
      emit("GCRESUME", 1);
      const loop = monitorEventLoopDelay({ resolution: 10 });
      loop.enable();
      const startCpu = process.cpuUsage();
      const startOps = counting ? { ...counting.counts } : undefined;
      const started = performance.now();
      try {
        return await work();
      } finally {
        const wallMs = performance.now() - started;
        loop.disable();
        const cpu = process.cpuUsage(startCpu);
        const memory = process.memoryUsage();
        const ops = counting && startOps ? counting.counts : undefined;
        const record: StageRecord = {
          stage: name,
          wallMs: Math.round(wallMs),
          cpuMs: Math.round((cpu.user + cpu.system) / 1000),
          rssEndMb: mb(memory.rss),
          rssPeakMb: mb(process.resourceUsage().maxRSS * 1024),
          heapEndMb: mb(memory.heapUsed),
          externalEndMb: mb(memory.external),
          loopDelayMaxMs: Math.round(loop.max / 1e6),
          ...(ops && startOps
            ? {
                storeOps: {
                  get: ops.get - startOps.get,
                  put: ops.put - startOps.put,
                  copy: ops.copy - startOps.copy,
                  list: ops.list - startOps.list,
                  delete: ops.delete - startOps.delete,
                  readMb: mb(ops.bytesRead - startOps.bytesRead),
                  writtenMb: mb(ops.bytesWritten - startOps.bytesWritten)
                }
              }
            : {}),
          ...(note ? { note: note() } : {})
        };
        emit("GCPAUSE", 1);
        globalThis.gc?.();
        emit("GCRESUME", 1);
        const live = process.memoryUsage();
        record.liveEndMb = mb(live.heapUsed + live.external);
        stages.push(record);
        emit("STAGE", record);
      }
    }
  };
}

async function openDatabase(dataDir: string): Promise<{ client: PGlite; db: Database }> {
  mkdirSync(dirname(dataDir), { recursive: true });
  const client = new PGlite(dataDir);
  await client.waitReady;
  const root = resolve(HERE, "../../db/drizzle");
  const ran = await client
    .query<{ n: string }>(
      "select count(*)::text as n from information_schema.tables where table_name = 'site'"
    )
    .then((result) => Number(result.rows[0]?.n ?? 0));
  if (ran === 0) {
    const journal = JSON.parse(readFileSync(join(root, "meta/_journal.json"), "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    for (const entry of journal.entries) {
      const text = readFileSync(join(root, `${entry.tag}.sql`), "utf8");
      for (const statement of text.split("--> statement-breakpoint")) {
        const query = statement.trim();
        if (query) await client.exec(query);
      }
    }
  }
  return { client, db: drizzle(client, { schema: fullSchema }) as unknown as Database };
}

// ---------------------------------------------------------------------------
// Child: import pipeline

type ChildArgs = {
  origin: string;
  cdn: string;
  workdir: string;
  fixture: Fixture;
  mode: string;
  interval: number;
  concurrency: number;
};

async function childPrepare(args: ChildArgs) {
  emit("MODULES", { rssMb: mb(process.memoryUsage().rss) });
  const { client, db } = await openDatabase(join(args.workdir, "pg"));
  const existing = await db.select().from(site).where(eq(site.id, SITE_ID)).limit(1);
  if (existing.length === 0) {
    await db.insert(account).values({ id: "bench-acct", name: "Acme", slug: "acme" });
    await db.insert(site).values({
      id: SITE_ID,
      accountId: "bench-acct",
      name: "Acme Trails",
      slug: "acme-trails",
      sourceUrl: args.origin,
      status: "importing"
    });
    await updateImporterSettings(db, ADMIN, {
      decisionEnabled: false,
      maxPages: args.fixture.pages + 10,
      maxAssets: Math.max(20_000, args.fixture.pages * 2)
    });
  }
  const counting = new CountingBlobStore(new FileStore(join(args.workdir, "store")));
  return { client, db, counting };
}

async function childImportStages(args: ChildArgs): Promise<void> {
  process.env.FLAGSTAGE_ALLOW_PRIVATE_FETCH = "1";
  await ensurePlugins();
  const { client, db, counting } = await childPrepare(args);
  const runId = `bench-run-${Date.now()}`;
  await db
    .insert(importRun)
    .values({ id: runId, siteId: SITE_ID, sourceUrl: args.origin, status: "running" });
  const recorder = startStageRecorder(counting);
  const settings = await getImporterSettings(db);
  const caps = {
    maxPages: args.fixture.pages + 10,
    maxAssets: Math.max(20_000, args.fixture.pages * 2),
    maxDepth: 6
  };
  const baseline = {
    rssMb: mb(process.memoryUsage().rss),
    heapMb: mb(process.memoryUsage().heapUsed)
  };
  emit("BASELINE", baseline);
  const mediaOptions = {
    sourceUrl: args.origin,
    hosts: [] as string[],
    skipHosts: [] as string[],
    fetchPage: defaultMediaFetch,
    maxAssets: caps.maxAssets
  };
  const media = new MediaDownloads(mediaOptions);
  const prefix = importPrefix(runId);
  let progressWrites = 0;

  const crawled = await recorder.stage(
    "crawl",
    () =>
      crawlSite({
        sourceUrl: args.origin,
        appOrigin: "https://app.example.com",
        siteId: SITE_ID,
        caps,
        fetchPage: defaultFetch,
        media,
        store: counting,
        capturePrefix: prefix,
        concurrency: args.concurrency,
        hostIntervalMs: args.interval,
        onProgress: async (progress) => {
          progressWrites += 1;
          await db
            .update(importRun)
            .set({ stats: progress, updatedAt: new Date() })
            .where(eq(importRun.id, runId));
        }
      }),
    () => ({ progressWrites })
  );
  const counts = { pages: crawled.pages.length, assets: crawled.assets.length };
  // As in `runImport`, each stage's input is let go once its output exists, so
  // the peak is the pipeline's and not that of every stage's output at once.
  let held: ImportResult | undefined = crawled;
  const take = (): ImportResult => {
    const value = held as ImportResult;
    held = undefined;
    return value;
  };
  held = await recorder.stage(
    "hydrate",
    () => hydrateCaptured(counting, take()),
    () => counts
  );
  let rehosted: Awaited<ReturnType<typeof rehostAssets>> | undefined = await recorder.stage(
    "rehost",
    () => rehostAssets(take(), { ...mediaOptions, media }),
    () => ({
      downloaded: 0
    })
  );
  held = rehosted.result;
  const assetMap = rehosted.map;
  rehosted = undefined;
  let originals: OriginalInventory | undefined = inventoryOriginals(held.pages);
  held = await recorder.stage(
    "discover",
    async () =>
      discoverForImport(take(), {
        importer: "public",
        sourceUrl: args.origin,
        siteId: SITE_ID,
        existing: undefined,
        previous: undefined
      }).result
  );
  held = await recorder.stage("extract", async () => extractSharedBlocks(mapSiteMetas(take())));
  const canMakeVariants = (await sharpEncoder()) !== null;
  held = await recorder.stage("html-steps", async () =>
    runHtmlSteps(
      take(),
      { sourceUrl: args.origin, assets: assetMap, canMakeVariants },
      IMPORT_HTML_STEPS
    )
  );
  held = await recorder.stage("scaffold", () =>
    scaffoldSite(take(), {
      decide: async () => null,
      confidenceThreshold: settings.decisionConfidenceThreshold
    })
  );
  held = await recorder.stage("explain-baseline", async () => {
    const inventory = originals as OriginalInventory;
    originals = undefined;
    return addInventoryBaseline(
      await explainUncertainBlocks(take(), { region: "", settings }),
      inventory
    );
  });
  const final = { pages: held.pages.length, assets: held.assets.length };
  const finalPrefix = held.capturePrefix;
  const stored = await recorder.stage(
    "store",
    () =>
      storeImport({
        db,
        store: counting,
        siteId: SITE_ID,
        importRunId: runId,
        result: take(),
        appOrigin: "https://app.example.com"
      }),
    () => final
  );
  await recorder.stage("delete-capture", () => deleteCapture(counting, finalPrefix));
  emit("DONE", {
    mode: "stages",
    snapshotId: stored.snapshotId,
    runId,
    pages: counts.pages,
    assets: counts.assets,
    finalPages: final.pages,
    finalAssets: final.assets,
    maxRssMb: mb(process.resourceUsage().maxRSS * 1024),
    baseline,
    heapLimitMb: mb(
      Number(
        process.execArgv.includes("--expose-gc")
          ? (await import("node:v8")).getHeapStatistics().heap_size_limit
          : 0
      )
    ),
    stages: recorder.stages
  });
  await client.close();
}

async function childRunImport(args: ChildArgs): Promise<void> {
  process.env.FLAGSTAGE_ALLOW_PRIVATE_FETCH = "1";
  const { client, db, counting } = await childPrepare(args);
  const runId = `bench-run-e2e-${Date.now()}`;
  await db
    .insert(importRun)
    .values({ id: runId, siteId: SITE_ID, sourceUrl: args.origin, status: "queued" });
  const baseline = {
    rssMb: mb(process.memoryUsage().rss),
    heapMb: mb(process.memoryUsage().heapUsed)
  };
  emit("BASELINE", baseline);
  const started = performance.now();
  const cpu = process.cpuUsage();
  const stored = await runImport({
    db,
    store: counting,
    siteId: SITE_ID,
    importRunId: runId,
    sourceUrl: args.origin,
    appOrigin: "https://app.example.com",
    caps: { maxDepth: 6 },
    hostIntervalMs: args.interval,
    region: ""
  });
  const used = process.cpuUsage(cpu);
  const rows = await db.select().from(importRun).where(eq(importRun.id, runId));
  emit("DONE", {
    mode: "runImport",
    snapshotId: stored.snapshotId ?? null,
    status: rows[0]?.status,
    error: rows[0]?.error ?? null,
    wallMs: Math.round(performance.now() - started),
    cpuMs: Math.round((used.user + used.system) / 1000),
    maxRssMb: mb(process.resourceUsage().maxRSS * 1024),
    baseline,
    ops: counting.counts
  });
  await client.close();
}

// ---------------------------------------------------------------------------
// Child: first publish

async function childPublish(args: ChildArgs): Promise<void> {
  const { client, db, counting } = await childPrepare(args);
  const rows = await db.select().from(site).where(eq(site.id, SITE_ID)).limit(1);
  const snapshotId = rows[0]?.draftSnapshotId;
  if (!snapshotId) throw new Error("The import did not leave a draft snapshot to publish.");
  const recorder = startStageRecorder(counting);
  const baseline = {
    rssMb: mb(process.memoryUsage().rss),
    heapMb: mb(process.memoryUsage().heapUsed)
  };
  emit("BASELINE", baseline);
  const step: StepRunner = (name, work) => recorder.stage(name, work);
  const hostMapPath = join(args.workdir, "hostmap.json");
  const started = performance.now();
  const cpu = process.cpuUsage();
  const published = await approveImport({
    db,
    store: counting,
    siteId: SITE_ID,
    snapshotId,
    host: "acme-trails.localhost",
    hostMapPath,
    step,
    holdStatus: true
  });
  const used = process.cpuUsage(cpu);
  emit("DONE", {
    ok: published.ok,
    blocked: published.checks.blocked,
    changed: published.live?.changed.length ?? 0,
    wallMs: Math.round(performance.now() - started),
    cpuMs: Math.round((used.user + used.system) / 1000),
    maxRssMb: mb(process.resourceUsage().maxRSS * 1024),
    baseline,
    heapLimitMb: mb((await import("node:v8")).getHeapStatistics().heap_size_limit),
    stages: recorder.stages
  });
  await client.close();
}

// ---------------------------------------------------------------------------
// Child: crawl throughput (plain HTTP reads, the pacer and the workers are the subject)

async function childThroughput(args: ChildArgs): Promise<void> {
  process.env.FLAGSTAGE_ALLOW_PRIVATE_FETCH = "1";
  const store = new CountingBlobStore(
    new FileStore(join(args.workdir, `throughput-${args.interval}-${args.concurrency}`))
  );
  const caps = { maxPages: args.fixture.pages, maxAssets: args.fixture.pages * 2, maxDepth: 6 };
  const started = performance.now();
  let lastProgress = 0;
  const result = await crawlSite({
    sourceUrl: args.origin,
    appOrigin: "https://app.example.com",
    siteId: SITE_ID,
    caps,
    fetchPage: defaultFetch,
    store,
    concurrency: args.concurrency,
    hostIntervalMs: args.interval,
    urls: Array.from({ length: args.fixture.pages }, (_, index) => pagePath(index)),
    onProgress: () => {
      lastProgress = performance.now();
    }
  });
  const wallMs = performance.now() - started;
  emit("DONE", {
    interval: args.interval,
    concurrency: args.concurrency,
    pages: result.pages.length,
    assets: result.assets.length,
    fetches: result.pages.length + result.assets.length + 1,
    wallMs: Math.round(wallMs),
    lastProgressMs: Math.round(lastProgress - started),
    maxRssMb: mb(process.resourceUsage().maxRSS * 1024)
  });
}

// ---------------------------------------------------------------------------
// Child: browser render

function processTreeRssKb(root: number): number {
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const close = stat.lastIndexOf(")");
      const fields = stat.slice(close + 2).split(" ");
      const parent = Number(fields[1]);
      const pages = Number(fields[21]);
      const pid = Number(entry);
      rss.set(pid, pages * 4);
      children.set(parent, [...(children.get(parent) ?? []), pid]);
    } catch {
      // The process ended while it was being read.
    }
  }
  let total = 0;
  const walk = (pid: number) => {
    total += rss.get(pid) ?? 0;
    for (const child of children.get(pid) ?? []) walk(child);
  };
  walk(root);
  return total;
}

async function childRender(args: ChildArgs): Promise<void> {
  process.env.FLAGSTAGE_ALLOW_PRIVATE_FETCH = "1";
  const [kind, idle, renderConcurrency] = args.mode.split(":") as [string, string, string];
  const browser = await openBrowserFetch({
    concurrency: Number(renderConcurrency),
    idleTimeoutMs: Number(idle),
    noSandbox: true,
    guard: { env: ALLOW_ENV }
  });
  let peakTreeKb = 0;
  const sampler = setInterval(() => {
    peakTreeKb = Math.max(peakTreeKb, processTreeRssKb(process.pid));
  }, 200);
  const store = new CountingBlobStore(new FileStore(join(args.workdir, `render-${args.mode}`)));
  const started = performance.now();
  const result = await crawlSite({
    sourceUrl: args.origin,
    appOrigin: "https://app.example.com",
    siteId: SITE_ID,
    caps: { maxPages: args.fixture.pages, maxAssets: 100, maxDepth: 1 },
    fetchPage: defaultFetch,
    renderPage: browser.fetch,
    store,
    concurrency: Math.max(6, Number(renderConcurrency) + 2),
    hostIntervalMs: 0,
    urls: Array.from({ length: args.fixture.pages }, (_, index) => `/render/${kind}/${index}`)
  });
  const wallMs = performance.now() - started;
  clearInterval(sampler);
  peakTreeKb = Math.max(peakTreeKb, processTreeRssKb(process.pid));
  const stats = browser.stats();
  await browser.close();
  emit("DONE", {
    kind,
    idleMs: Number(idle),
    renderConcurrency: Number(renderConcurrency),
    pages: result.pages.length,
    wallMs: Math.round(wallMs),
    secondsPerPage: Math.round((wallMs / 1000 / Math.max(1, result.pages.length)) * 100) / 100,
    peakProcessTreeMb: Math.round(peakTreeKb / 1024),
    rendered: stats.rendered,
    fellBack: stats.fellBack
  });
}

const ALLOW_ENV = ALLOW_LOCAL;

// ---------------------------------------------------------------------------
// Child: the shipped fs driver

async function childFsStore(args: ChildArgs): Promise<void> {
  const store = new FsBlobStore(join(args.workdir, "fs-driver"));
  const body = new Uint8Array(1024);
  const samples: Array<{ keys: number; putMs: number; getMs: number }> = [];
  const marks = new Set([0, 500, 1_000, 2_500, 5_000, 10_000, 20_000]);
  let written = 0;
  const target = Math.max(...marks);
  while (written <= target) {
    if (marks.has(written)) {
      const started = performance.now();
      await store.put(`probe/${written}.bin`, body);
      const putMs = performance.now() - started;
      const readStarted = performance.now();
      await store.get(`probe/${written}.bin`);
      samples.push({
        keys: written,
        putMs: Math.round(putMs * 10) / 10,
        getMs: Math.round((performance.now() - readStarted) * 10) / 10
      });
      emit("SAMPLE", samples.at(-1));
    }
    await store.put(`bulk/${written}.bin`, body);
    written += 1;
  }
  emit("DONE", { samples });
}

// ---------------------------------------------------------------------------
// Parent

type ChildResult = {
  cgroup: { peakMb: number; oomKills: number; limit: string } | null;
  exitCode: number | null;
  signal: string | null;
  wallMs: number;
  stages: StageRecord[];
  done: Record<string, unknown> | null;
  baseline: Record<string, unknown> | null;
  samples: unknown[];
  stderr: string;
  lastStage: string | null;
  /** Highest V8 heap in use at the start of a garbage collection in the whole run, including a stage that did not finish. */
  heapPeakMb: number;
};

function pinned(cpus: string, command: string[]): string[] {
  return existsSync("/usr/bin/taskset") ? ["/usr/bin/taskset", "-c", cpus, ...command] : command;
}

let useCgroups = false;
const CGROUP_ROOT = "/sys/fs/cgroup";

/**
 * A memory-limited cgroup (v2) for one child, so the kernel enforces the limit
 * a task would have and Node sizes its heap from it, as it does in a container.
 * Needs root through passwordless `sudo`.
 */
function openCgroup(name: string, memory: string, cpus: string) {
  const path = `${CGROUP_ROOT}/flagstage-bench-${name}-${process.pid}`;
  const sudo = (...args: string[]) => spawnSync("sudo", ["-n", ...args], { encoding: "utf8" });
  const write = (file: string, value: string) => {
    const result = sudo("sh", "-c", `echo "$0" > "${path}/${file}"`, value);
    if (result.status !== 0) throw new Error(`Could not set ${file} on ${path}: ${result.stderr}`);
  };
  const made = sudo("mkdir", path);
  if (made.status !== 0) throw new Error(`Could not create the cgroup ${path}: ${made.stderr}`);
  write("memory.max", memory);
  write("memory.swap.max", "0");
  write("memory.oom.group", "1");
  write("cpuset.cpus", cpus);
  const read = (file: string) => {
    const result = sudo("cat", `${path}/${file}`);
    return result.status === 0 ? result.stdout.trim() : "";
  };
  return {
    procs: `${path}/cgroup.procs`,
    finish() {
      const peak = Number(read("memory.peak"));
      const events = read("memory.events");
      const oomKills = Number(/oom_kill (\d+)/.exec(events)?.[1] ?? 0);
      sudo("rmdir", path);
      return { peakMb: Math.round(peak / MB), oomKills, limit: memory };
    }
  };
}

function runChild(input: {
  name: string;
  args: string[];
  cpus: string;
  /** With `cgroups`, the memory limit for this child, such as "4G". */
  memory?: string;
  nodeArgs?: string[];
  env?: Record<string, string>;
}): Promise<ChildResult> {
  const script = fileURLToPath(import.meta.url);
  const node = [
    process.execPath,
    "--import",
    "tsx",
    "--expose-gc",
    "--trace-gc",
    ...(input.nodeArgs ?? []),
    script,
    "--child",
    ...input.args
  ];
  const cgroup =
    useCgroups && input.memory
      ? openCgroup(input.name.replace(/\W+/g, "-"), input.memory, input.cpus)
      : null;
  const env = { ...process.env, ...ALLOW_LOCAL, ...input.env, CI: "" };
  const command = cgroup
    ? [
        "sudo",
        "-n",
        "sh",
        "-c",
        'echo $$ > "$0" && exec "$@"',
        cgroup.procs,
        "setpriv",
        `--reuid=${process.getuid?.() ?? 0}`,
        `--regid=${process.getgid?.() ?? 0}`,
        "--init-groups",
        "env",
        ...Object.entries(env)
          .filter(([key]) =>
            /^(PATH|HOME|LANG|TMPDIR|FLAGSTAGE_ALLOW_PRIVATE_FETCH|NODE_OPTIONS|CI)$/.test(key)
          )
          .map(([key, value]) => `${key}=${value}`),
        ...node
      ]
    : pinned(input.cpus, node);
  const started = performance.now();
  const stages: StageRecord[] = [];
  const samples: unknown[] = [];
  let done: Record<string, unknown> | null = null;
  let baseline: Record<string, unknown> | null = null;
  let stderr = "";
  let buffer = "";
  let gcPeakMb = 0;
  let heapPeakMb = 0;
  let gcPaused = false;
  const child = spawn(command[0] as string, command.slice(1), {
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4000);
  });
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      const match = /^@@(\w+) (.*)$/.exec(line);
      if (!match) {
        const gc = /ms: [A-Za-z-]+(?: \([^)]*\))? ([\d.]+) \([\d.]+\) ->/.exec(line);
        if (gc && !gcPaused) {
          gcPeakMb = Math.max(gcPeakMb, Number(gc[1]));
          heapPeakMb = Math.max(heapPeakMb, Number(gc[1]));
        }
        continue;
      }
      const value = JSON.parse(match[2] as string) as never;
      if (match[1] === "GCPAUSE") gcPaused = true;
      else if (match[1] === "GCRESUME") gcPaused = false;
      else if (match[1] === "STAGE") {
        const record = value as StageRecord;
        record.heapPeakMb = Math.round(Math.max(gcPeakMb, record.heapEndMb) * 10) / 10;
        gcPeakMb = 0;
        stages.push(record);
        console.error(
          `  [${input.name}] ${record.stage.padEnd(16)} ${(record.wallMs / 1000).toFixed(1).padStart(8)} s  peak rss ${record.rssPeakMb} MB  peak heap ${record.heapPeakMb} MB`
        );
      } else if (match[1] === "DONE") done = value;
      else if (match[1] === "BASELINE") baseline = { ...baseline, ...(value as object) };
      else if (match[1] === "MODULES")
        baseline = { ...baseline, modulesRssMb: (value as { rssMb: number }).rssMb };
      else if (match[1] === "SAMPLE") samples.push(value);
    }
  });
  return new Promise((done$) => {
    child.on("close", (exitCode, signal) =>
      done$({
        exitCode,
        signal,
        cgroup: cgroup?.finish() ?? null,
        wallMs: Math.round(performance.now() - started),
        stages,
        done,
        baseline,
        samples,
        stderr,
        lastStage: stages.at(-1)?.stage ?? null,
        heapPeakMb: Math.round(heapPeakMb * 10) / 10
      })
    );
  });
}

async function startServer(fixture: Fixture, workdir: string, latencyMs: number) {
  const script = fileURLToPath(import.meta.url);
  const command = pinned(serverCpu(), [
    process.execPath,
    "--import",
    "tsx",
    script,
    "--child",
    "--role",
    "server",
    "--fixture",
    JSON.stringify(fixture),
    "--latency",
    String(latencyMs),
    "--workdir",
    workdir
  ]);
  const child: ChildProcess = spawn(command[0] as string, command.slice(1), {
    stdio: ["ignore", "pipe", "inherit"]
  });
  const ready = await new Promise<{ origin: string; cdn: string }>((done, fail) => {
    let buffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const match = /@@READY (.*)\n/.exec(buffer);
      if (match) done(JSON.parse(match[1] as string) as { origin: string; cdn: string });
    });
    child.on("close", () => fail(new Error("The fixture server stopped before it was ready.")));
  });
  return { ...ready, stop: () => child.kill("SIGTERM"), child };
}

function table(headers: string[], rows: Array<Array<string | number>>): string {
  const all = [headers, ...rows.map((row) => row.map(String))];
  const widths = headers.map((_, column) =>
    Math.max(...all.map((row) => (row[column] ?? "").length))
  );
  const line = (row: string[]) =>
    `| ${row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ")} |`;
  return [
    line(headers),
    `| ${widths.map((width) => "-".repeat(width)).join(" | ")} |`,
    ...rows.map((row) => line(row.map(String)))
  ].join("\n");
}

function cgroupNote(run: ChildResult): string {
  if (!run.cgroup) return "";
  return `Cgroup limit ${run.cgroup.limit}: peak ${run.cgroup.peakMb} MB including file cache, ${run.cgroup.oomKills} kernel OOM kill(s). `;
}

function stageTable(stages: StageRecord[]): string {
  return table(
    [
      "stage",
      "wall s",
      "cpu s",
      "rss end MB",
      "rss peak MB",
      "heap peak MB",
      "heap MB",
      "external MB",
      "live after gc MB",
      "loop max ms",
      "store ops (get/put/copy)"
    ],
    stages.map((stage) => [
      stage.stage,
      (stage.wallMs / 1000).toFixed(1),
      (stage.cpuMs / 1000).toFixed(1),
      stage.rssEndMb,
      stage.rssPeakMb,
      stage.heapPeakMb ?? "",
      stage.heapEndMb,
      stage.externalEndMb,
      stage.liveEndMb ?? "",
      stage.loopDelayMaxMs,
      stage.storeOps ? `${stage.storeOps.get}/${stage.storeOps.put}/${stage.storeOps.copy}` : ""
    ])
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      child: { type: "boolean" },
      role: { type: "string" },
      pages: { type: "string" },
      "page-kb": { type: "string" },
      "asset-kb": { type: "string" },
      "asset-ratio": { type: "string" },
      "remote-ratio": { type: "string" },
      "import-cpus": { type: "string" },
      "publish-cpus": { type: "string" },
      "import-node-args": { type: "string" },
      "publish-node-args": { type: "string" },
      "throughput-pages": { type: "string" },
      "render-pages": { type: "string" },
      scenarios: { type: "string" },
      workdir: { type: "string" },
      out: { type: "string" },
      keep: { type: "boolean" },
      e2e: { type: "boolean" },
      cgroups: { type: "boolean" },
      "import-memory": { type: "string" },
      "publish-memory": { type: "string" },
      fixture: { type: "string" },
      origin: { type: "string" },
      cdn: { type: "string" },
      latency: { type: "string" },
      mode: { type: "string" },
      interval: { type: "string" },
      concurrency: { type: "string" }
    },
    strict: true
  });

  if (process.env.CI) {
    throw new Error("This benchmark is not run in CI. Run it by hand on a machine you control.");
  }

  const fixture: Fixture = values.fixture
    ? (JSON.parse(values.fixture) as Fixture)
    : {
        pages: Number(values.pages ?? 20_000),
        pageKb: Number(values["page-kb"] ?? 18),
        assetKb: Number(values["asset-kb"] ?? 12),
        assetRatio: Number(values["asset-ratio"] ?? 0.5),
        remoteRatio: Number(values["remote-ratio"] ?? 0.1)
      };

  if (values.child) {
    const args: ChildArgs = {
      origin: values.origin ?? "",
      cdn: values.cdn ?? "",
      workdir: values.workdir ?? "",
      fixture,
      mode: values.mode ?? "",
      interval: Number(values.interval ?? 0),
      concurrency: Number(values.concurrency ?? 6)
    };
    const role = values.role ?? "";
    if (role === "server") return serveFixture(fixture, Number(values.latency ?? 0));
    if (role === "import") return childImportStages(args);
    if (role === "run-import") return childRunImport(args);
    if (role === "publish") return childPublish(args);
    if (role === "throughput") return childThroughput(args);
    if (role === "render") return childRender(args);
    if (role === "fsstore") return childFsStore(args);
    throw new Error(`Unknown child role "${role}".`);
  }

  const scenarios = new Set(
    (values.scenarios ?? "import,publish,throughput,render,fsstore").split(",")
  );
  const workdir = values.workdir ?? mkdtempSync(join(tmpdir(), "flagstage-bench-"));
  mkdirSync(workdir, { recursive: true });
  useCgroups = Boolean(values.cgroups);
  const importMemory = values["import-memory"] ?? "4G";
  const publishMemory = values["publish-memory"] ?? "2G";
  const importCpus = Number(values["import-cpus"] ?? 2);
  const publishCpus = Number(values["publish-cpus"] ?? 1);
  const importCpuSet = `0-${importCpus - 1}`;
  const publishCpuSet = `0-${publishCpus - 1}`;
  const split = (text: string | undefined) => (text ? text.split(/\s+/).filter(Boolean) : []);
  const results: Record<string, unknown> = {
    fixture,
    importCpus,
    publishCpus,
    node: process.version
  };
  console.error(`Benchmark scratch directory: ${workdir}`);
  console.error(`Fixture: ${JSON.stringify(fixture)}`);

  const server = await startServer(fixture, workdir, 0);
  const common = (role: string, extra: string[] = [], dir = workdir, shape: Fixture = fixture) => [
    "--role",
    role,
    "--origin",
    server.origin,
    "--cdn",
    server.cdn,
    "--workdir",
    dir,
    "--fixture",
    JSON.stringify(shape),
    ...extra
  ];
  const serverStats = async () =>
    (await (await fetch(`${server.origin}/__stats`)).json()) as ServerStats;
  const report: string[] = [];

  try {
    if (scenarios.has("import")) {
      console.error("\n== import pipeline, stage by stage ==");
      const importDir = join(workdir, "import");
      const stages = await runChild({
        name: "import",
        args: common("import", ["--interval", "0", "--concurrency", "6"], importDir),
        cpus: importCpuSet,
        memory: importMemory,
        nodeArgs: split(values["import-node-args"])
      });
      results.import = stages;
      report.push(`### Import pipeline, ${importCpus} CPUs\n`);
      report.push(cgroupNote(stages));
      if (stages.done) {
        const done = stages.done as {
          maxRssMb: number;
          pages: number;
          assets: number;
          finalPages: number;
          finalAssets: number;
          heapLimitMb: number;
          baseline: { rssMb: number };
        };
        report.push(
          `Crawled ${done.pages} pages and ${done.assets} assets. Stored ${done.finalPages} page files and ${done.finalAssets} asset files. Peak RSS ${done.maxRssMb} MB, peak heap ${stages.heapPeakMb} MB (baseline after setup ${done.baseline.rssMb} MB, V8 heap limit ${done.heapLimitMb} MB).\n`
        );
      } else {
        report.push(
          `The import process did not finish: exit ${stages.exitCode}, signal ${stages.signal}, last stage finished "${stages.lastStage}", peak heap ${stages.heapPeakMb} MB. ${stages.stderr.split("\n").filter(Boolean).slice(-6).join(" / ")}\n`
        );
      }
      report.push(stageTable(stages.stages), "");
      report.push(`Server saw ${JSON.stringify(await serverStats())}\n`);

      if (stages.done && values.e2e) {
        console.error("\n== import through runImport (cross-check) ==");
        const e2eDir = join(workdir, "import-e2e");
        const e2e = await runChild({
          name: "run-import",
          args: common("run-import", ["--interval", "0"], e2eDir),
          cpus: importCpuSet,
          memory: importMemory,
          nodeArgs: split(values["import-node-args"])
        });
        results.runImport = e2e;
        report.push(`### runImport end to end (host interval 0)\n`);
        report.push(
          e2e.done
            ? `\`\`\`\n${JSON.stringify({ ...e2e.done, heapPeakMb: e2e.heapPeakMb })}\n\`\`\`\n`
            : `Did not finish: exit ${e2e.exitCode}, signal ${e2e.signal}. ${e2e.stderr.split("\n").filter(Boolean).slice(-6).join(" / ")}\n`
        );
        rmSync(e2eDir, { recursive: true, force: true });
      }
    }

    if (scenarios.has("publish")) {
      console.error("\n== first full publish ==");
      const importDir = join(workdir, "import");
      if (!existsSync(importDir))
        throw new Error("Run the import scenario first: the publish needs its snapshot.");
      const publish = await runChild({
        name: "publish",
        args: common("publish", [], importDir),
        cpus: publishCpuSet,
        memory: publishMemory,
        nodeArgs: split(values["publish-node-args"])
      });
      results.publish = publish;
      report.push(`### First full publish (approveImport), ${publishCpus} CPU\n`);
      report.push(cgroupNote(publish));
      if (publish.done) {
        const done = publish.done as {
          wallMs: number;
          maxRssMb: number;
          changed: number;
          ok: boolean;
          blocked: boolean;
          heapLimitMb: number;
          baseline: { rssMb: number };
        };
        report.push(
          `ok=${done.ok} blocked=${done.blocked}. Wrote ${done.changed} live objects in ${(done.wallMs / 1000).toFixed(1)} s. Peak RSS ${done.maxRssMb} MB (baseline ${done.baseline.rssMb} MB, V8 heap limit ${done.heapLimitMb} MB).\n`
        );
      } else {
        report.push(
          `The publish process did not finish: exit ${publish.exitCode}, signal ${publish.signal}, last step finished "${publish.lastStage}". ${publish.stderr.split("\n").filter(Boolean).slice(-6).join(" / ")}\n`
        );
      }
      report.push(stageTable(publish.stages), "");
    }

    if (scenarios.has("throughput")) {
      console.error("\n== crawl throughput ==");
      const pages = Number(values["throughput-pages"] ?? 400);
      const small: Fixture = { ...fixture, pages };
      const rows: Array<Array<string | number>> = [];
      const runs: unknown[] = [];
      for (const [interval, concurrency] of [
        [200, 6],
        [200, 20],
        [50, 6],
        [0, 6],
        [0, 20]
      ] as const) {
        const dir = join(workdir, "throughput");
        const run = await runChild({
          name: `throughput ${interval}ms x${concurrency}`,
          args: common(
            "throughput",
            ["--interval", String(interval), "--concurrency", String(concurrency)],
            dir,
            small
          ),
          cpus: importCpuSet
        });
        runs.push(run);
        const done = run.done as {
          fetches: number;
          wallMs: number;
          pages: number;
          assets: number;
        } | null;
        if (!done) {
          rows.push([interval, concurrency, "failed", "", "", ""]);
          continue;
        }
        const perSecond = done.fetches / (done.wallMs / 1000);
        // The whole site: its pages, its local and remote images, and about ten
        // one-off files (robots.txt, sitemaps, home page, stylesheet, script).
        const fullFetches =
          fixture.pages +
          imageCount(fixture) +
          Math.round(fixture.pages * fixture.remoteRatio) +
          10;
        rows.push([
          interval,
          concurrency,
          done.fetches,
          (done.wallMs / 1000).toFixed(1),
          perSecond.toFixed(1),
          `${(fullFetches / perSecond / 60).toFixed(1)} min`
        ]);
        rmSync(dir, { recursive: true, force: true });
      }
      results.throughput = runs;
      report.push(`### Crawl throughput, plain HTTP, local server (${pages} pages per run)\n`);
      report.push(
        table(
          [
            "host interval ms",
            "workers",
            "fetches",
            "wall s",
            "fetches/s",
            `projected for ${fixture.pages} pages`
          ],
          rows
        ),
        ""
      );
    }

    if (scenarios.has("render")) {
      console.error("\n== browser render ==");
      const pages = Number(values["render-pages"] ?? 16);
      const small: Fixture = { ...fixture, pages };
      const rows: Array<Array<string | number>> = [];
      const runs: unknown[] = [];
      for (const [kind, idle, concurrency] of [
        ["quiet", 10_000, 4],
        ["busy", 10_000, 4],
        ["busy", 3_000, 4],
        ["busy", 10_000, 8],
        ["quiet", 10_000, 8]
      ] as const) {
        const run = await runChild({
          name: `render ${kind} idle ${idle} x${concurrency}`,
          args: common(
            "render",
            ["--mode", `${kind}:${idle}:${concurrency}`],
            join(workdir, "render"),
            small
          ),
          cpus: importCpuSet
        });
        runs.push(run);
        const done = run.done as {
          wallMs: number;
          pages: number;
          secondsPerPage: number;
          peakProcessTreeMb: number;
          fellBack: number;
        } | null;
        if (!done) {
          rows.push([
            kind,
            idle,
            concurrency,
            "failed",
            "",
            "",
            run.stderr.split("\n").filter(Boolean).slice(-2).join(" / ")
          ]);
          continue;
        }
        rows.push([
          kind,
          idle,
          concurrency,
          done.pages,
          done.secondsPerPage,
          done.peakProcessTreeMb,
          `${((done.secondsPerPage * fixture.pages) / 3600).toFixed(1)} h`
        ]);
      }
      results.render = runs;
      report.push(`### Browser render, ${pages} pages per run, no host interval\n`);
      report.push(
        table(
          [
            "page",
            "idle wait ms",
            "render workers",
            "pages",
            "s per page",
            "peak process tree MB",
            `projected for ${fixture.pages} pages`
          ],
          rows
        ),
        ""
      );
    }

    if (scenarios.has("fsstore")) {
      console.error("\n== fs storage driver ==");
      const run = await runChild({
        name: "fsstore",
        args: common("fsstore", [], join(workdir, "fsstore")),
        cpus: "0"
      });
      results.fsstore = run;
      report.push(`### Shipped fs storage driver, one put and one get as the store grows\n`);
      report.push(
        table(
          ["keys already stored", "put ms", "get ms"],
          (run.samples as Array<{ keys: number; putMs: number; getMs: number }>).map((sample) => [
            sample.keys,
            sample.putMs,
            sample.getMs
          ])
        ),
        ""
      );
    }
  } finally {
    server.stop();
  }

  console.log(report.join("\n"));
  if (values.out) writeFileSync(values.out, JSON.stringify(results, null, 2));
  if (!values.keep && !values.workdir) rmSync(workdir, { recursive: true, force: true });
  else console.error(`Scratch directory kept at ${workdir}`);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  }
);
