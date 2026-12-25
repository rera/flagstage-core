import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import { isBeaconPage, analyticsStamp, withAnalytics } from "@flagstage/analytics";
import type { Database } from "@flagstage/db";
import { importRun, leadForm, site, siteRedirect, snapshot } from "@flagstage/db";
import {
  ensureFinishedOutput,
  materializeOutput,
  notePublishChecks,
  reviewStoredPublish,
  syncSiteLive,
  untimedSteps,
  writeHostMap,
  type LiveSync,
  type StepRunner
} from "@flagstage/publish";
import type { PublishChecks } from "@flagstage/sitebuild";
import {
  hashBytes,
  blobPrefix,
  blobKey,
  commitSourceTree,
  livePrefix,
  readOutputFile,
  readOutputManifest,
  snapshotPrefix,
  type BlobStore
} from "@flagstage/storage";

import { isDownload, readCapturedText } from "./capture";
import { legacyFormPosts, type LegacyFormPost } from "./forms";
import { RunSupersededError } from "./run-progress";
import type { ImportResult } from "./types";

const TEXT = new TextDecoder();

export async function storeImport(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  importRunId: string;
  result: ImportResult;
  /**
   * Where the analytics beacon reports. The pages are stored with it already in
   * place, the way an edit stores them, so the first edit rewrites only the
   * pages it changes. Leave it out and pages are stored as crawled.
   */
  appOrigin?: string;
}): Promise<{ snapshotId: string }> {
  const snapshotId = randomUUID();
  const prefix = snapshotPrefix(input.siteId, snapshotId);
  const sites = await input.db.select().from(site).where(eq(site.id, input.siteId)).limit(1);
  const assets = new Set(input.result.assets);
  const references = new Map<string, import("@flagstage/storage").SourceEntry & { key: string }>();
  let files = new Map<string, Uint8Array>();
  for (const file of [...input.result.pages, ...input.result.assets]) {
    if (file.stored) {
      const type = file.contentType.split(";")[0]?.trim().toLowerCase();
      const downloadType =
        type && /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream";
      references.set(
        file.path,
        assets.has(file) && isDownload(file) ? { ...file.stored, downloadType } : file.stored
      );
    } else files.set(file.path, file.body);
  }
  let meta: Record<string, string> | undefined;
  if (input.appOrigin) {
    const enabled = sites[0]?.analyticsEnabled !== false;
    files = withAnalytics(files, enabled, input.appOrigin, input.siteId);
    for (const file of input.result.pages) {
      if (!file.stored || !isBeaconPage(file.path)) continue;
      const page = await readCapturedText(input.store, file);
      const body = withAnalytics(
        new Map([[page.path, page.body]]),
        enabled,
        input.appOrigin,
        input.siteId
      ).get(page.path);
      if (body && Buffer.compare(body, page.body) !== 0) {
        const hash = hashBytes(body);
        const key = blobKey(blobPrefix(input.siteId), hash);
        await input.store.put(key, body, "application/octet-stream");
        references.set(page.path, { key, hash, size: body.length });
      }
    }
    meta = { analytics: analyticsStamp(enabled, input.appOrigin) };
  }
  const stored = await commitSourceTree(input.store, {
    siteId: input.siteId,
    storagePrefix: prefix,
    parent: null,
    references,
    files,
    meta
  });
  await materializeOutput({ store: input.store, siteId: input.siteId, storagePrefix: prefix });
  const legacy = await legacyPostsInOutput(input.store, prefix, sites[0]?.sourceUrl ?? null);
  const report =
    legacy.length === 0
      ? input.result.report
      : { ...input.result.report, legacyForms: legacyFormRows(legacy) };
  const now = new Date();
  await input.db.insert(snapshot).values({
    id: snapshotId,
    siteId: input.siteId,
    kind: "import",
    storagePrefix: prefix,
    fileCount: stored.fileCount,
    bytes: stored.bytes,
    createdAt: now
  });
  const pagePaths = input.result.pagePaths ?? [];
  if (pagePaths.length > 0) {
    await input.db
      .delete(siteRedirect)
      .where(and(eq(siteRedirect.siteId, input.siteId), inArray(siteRedirect.fromPath, pagePaths)));
  }
  for (const redirect of input.result.redirects) {
    await input.db
      .insert(siteRedirect)
      .values({
        id: randomUUID(),
        siteId: input.siteId,
        fromPath: redirect.fromPath,
        toPath: redirect.toPath,
        code: 301,
        source: redirect.source
      })
      .onConflictDoNothing();
  }
  for (const form of input.result.forms) {
    await input.db
      .insert(leadForm)
      .values({
        id: randomUUID(),
        siteId: input.siteId,
        formKey: form.formKey,
        name: form.name
      })
      .onConflictDoNothing({ target: [leadForm.siteId, leadForm.formKey] });
  }
  await input.db.transaction(async (tx) => {
    const finished = await tx
      .update(importRun)
      .set({
        status: "preview",
        stats: input.result.stats,
        fidelityReport: report,
        updatedAt: new Date()
      })
      .where(and(eq(importRun.id, input.importRunId), eq(importRun.status, "running")))
      .returning({ id: importRun.id });
    // A run that was replaced or deleted does not get to move the site to its own snapshot.
    if (finished.length === 0) throw new RunSupersededError();
    await tx
      .update(site)
      .set({ status: "preview", draftSnapshotId: snapshotId })
      .where(eq(site.id, input.siteId));
  });
  return { snapshotId };
}

export async function approveImport(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  snapshotId: string;
  host?: string;
  hostMapPath?: string;
  /** The CDN invalidation for what the live sync changed. See `syncLive`. */
  invalidate?: (sync: LiveSync) => Promise<void>;
  /** Runs once the snapshot's output is built and before the site goes live. A throw keeps the old live tree. */
  beforeLive?: (storagePrefix: string) => Promise<void>;
  /** Times each phase. Left out, the phases run untimed. */
  step?: StepRunner;
  /** Leave the site's status for the caller, who sets it once the whole publish has finished. */
  holdStatus?: boolean;
}): Promise<{ ok: boolean; publicPrefix: string; live?: LiveSync; checks: PublishChecks }> {
  const step = input.step ?? untimedSteps;
  const snaps = await input.db
    .select()
    .from(snapshot)
    .where(eq(snapshot.id, input.snapshotId))
    .limit(1);
  const storagePrefix = snaps[0]?.storagePrefix;
  if (!storagePrefix) throw new Error("Import snapshot is missing.");
  const sites = await input.db.select().from(site).where(eq(site.id, input.siteId)).limit(1);
  const previousId = sites[0]?.currentSnapshotId;
  const previous = previousId
    ? await input.db.select().from(snapshot).where(eq(snapshot.id, previousId)).limit(1)
    : [];
  // The import already built this snapshot's output. Building it again reads
  // and stitches every page a second time, which is minutes of CPU and over a
  // gigabyte of heap on a site of 20,000 pages. It is built again only when
  // that build left an embed as a link, so go live asks about it once more.
  await step("build-output", () =>
    ensureFinishedOutput({
      store: input.store,
      siteId: input.siteId,
      storagePrefix,
      previousStoragePrefix: previous[0]?.storagePrefix
    })
  );
  const { checks, legacy } = await step("review", async () => ({
    checks: await reviewStoredPublish({
      store: input.store,
      storagePrefix,
      previousStoragePrefix: previous[0]?.storagePrefix,
      mode: previousId ? "later" : "import"
    }),
    legacy: await legacyPostsInOutput(input.store, storagePrefix, sites[0]?.sourceUrl ?? null)
  }));
  if (checks.blocked) {
    await notePublishChecks(input.db, input.siteId, checks);
    await writeLegacyForms(input.db, input.siteId, legacy);
    return { ok: false, publicPrefix: livePrefix(input.siteId), checks };
  }
  const beforeLive = input.beforeLive;
  if (beforeLive) await step("edge-rules", () => beforeLive(storagePrefix));
  await step("switch", () =>
    input.db
      .update(site)
      .set(
        input.holdStatus
          ? { currentSnapshotId: input.snapshotId }
          : { currentSnapshotId: input.snapshotId, status: "live" }
      )
      .where(eq(site.id, input.siteId))
  );
  const live = await step("sync-live", () =>
    syncSiteLive(input.db, input.store, input.siteId, input.invalidate)
  );
  if (input.host && input.hostMapPath)
    writeHostMap(input.hostMapPath, input.host, live.publicPrefix);
  await notePublishChecks(input.db, input.siteId, checks);
  await writeLegacyForms(input.db, input.siteId, legacy);
  return { ok: true, publicPrefix: live.publicPrefix, live, checks };
}

async function legacyPostsInOutput(
  store: BlobStore,
  storagePrefix: string,
  sourceUrl: string | null
): Promise<LegacyFormPost[]> {
  if (!sourceUrl) return [];
  let origin: URL;
  try {
    origin = new URL(sourceUrl);
  } catch {
    return [];
  }
  const manifest = await readOutputManifest(store, storagePrefix);
  if (!manifest) return [];
  const hits: LegacyFormPost[] = [];
  for (const rel of Object.keys(manifest.files).sort()) {
    if (manifest.downloads?.[rel] || !isPublicHtml(rel)) continue;
    const object = await readOutputFile(store, storagePrefix, manifest, rel);
    if (!object) continue;
    hits.push(...legacyFormPosts(TEXT.decode(object.body), rel, origin));
  }
  return hits;
}

function isPublicHtml(rel: string): boolean {
  const lower = rel.toLowerCase();
  if (!lower.endsWith(".html") && !lower.endsWith(".htm")) return false;
  const top = rel.split("/")[0];
  return top !== "_inc" && top !== "_templates" && top !== ".flagstage";
}

/**
 * Records forms that still post to the imported site.
 * Overview lists them. The editor shows `publishChecks` only, so this list stays off that screen.
 */
async function writeLegacyForms(
  db: Database,
  siteId: string,
  hits: readonly LegacyFormPost[]
): Promise<void> {
  const runs = await db.select().from(importRun).where(eq(importRun.siteId, siteId));
  const latest = runs
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    .at(-1);
  if (!latest) return;
  const report = asReport(latest.fidelityReport);
  const had = Object.prototype.hasOwnProperty.call(report, "legacyForms");
  if (hits.length === 0 && !had) return;
  if (hits.length === 0) delete report.legacyForms;
  else {
    report.legacyForms = legacyFormRows(hits);
  }
  await db
    .update(importRun)
    .set({ fidelityReport: report, updatedAt: new Date() })
    .where(eq(importRun.id, latest.id));
}

function legacyFormRows(hits: readonly LegacyFormPost[]) {
  return hits.map((hit) => ({
    page: hit.page,
    kind: hit.kind,
    detail: hit.detail
  }));
}

function asReport(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return { ...(value as Record<string, unknown>) };
}
