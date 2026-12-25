import { createHash, randomBytes, randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import { getEditSettings } from "@flagstage/core";
import type { Database } from "@flagstage/db";
import {
  accountSkill,
  changeRequest,
  message,
  previewSession,
  site,
  siteSchedule,
  snapshot,
  thread
} from "@flagstage/db";
import {
  armSchedule,
  confirmSchedule,
  ensureOutput,
  insertSchedule,
  materializeOutput,
  notePublishChecks,
  parseAlertPhrase,
  parseSchedulePhrase,
  recordPublish,
  reviewStoredPublish,
  swapLive,
  syncSiteLive,
  untimedSteps,
  writeHostMap,
  type LiveSync,
  type PublishChecks,
  type StepRunner
} from "@flagstage/publish";
import {
  blobKey,
  blobPrefix,
  type SourceEntry,
  commitSourceDelta,
  hashBytes,
  loadSourceManifest,
  mapLimit,
  readSourceFiles,
  SOURCE_CONCURRENCY,
  snapshotPrefix,
  type BlobStore,
  type SourceManifest
} from "@flagstage/storage";

import { analyticsStamp, isBeaconPage, withAnalytics } from "@flagstage/analytics";

import { mayChangeTimelineRow, runAlertIntent } from "./alerts";
import { maybeAlertBudget } from "./budget";
import { withMoveRedirects } from "./page-moves";
import { formatAccountSkills } from "./prompt";
import { checkTrust } from "./runner";
import { customerReply } from "./site-tools/guard";
import { editWithinHandLimit, type GuardedEdit } from "./site-tools/retry";
import type { AgentRunner } from "./subprocess";
import {
  workspaceBudget,
  selectStaged,
  stageFiles,
  workspaceSource,
  type WorkspaceSource
} from "./workspace";

const LOCK_MS = 15 * 60 * 1000;

function sessionPrefix(siteId: string): string {
  return `sites/${siteId}/session/`;
}

function estimateUsage(request: string, files: Map<string, Uint8Array>) {
  const inputTokens = Math.max(1, Math.ceil(request.length / 4));
  let outputBytes = 0;
  for (const body of files.values()) outputBytes += body.byteLength;
  const outputTokens = Math.max(1, Math.ceil(outputBytes / 4));
  const estimatedUsd = (inputTokens / 1000) * 0.000035 + (outputTokens / 1000) * 0.00014;
  return { inputTokens, outputTokens, estimatedUsd, estimated: true };
}

/**
 * A saved turn holds only the files it loaded, read from `baseId`. It is
 * resumed only on that same snapshot, since its files would undo anything the
 * draft took on since.
 */
async function loadSession(
  store: BlobStore,
  siteId: string,
  baseId: string
): Promise<Map<string, Uint8Array> | "missing" | "corrupt"> {
  const prefix = sessionPrefix(siteId);
  let items: Array<{ key: string; size: number }>;
  try {
    items = await store.list(prefix);
    workspaceBudget()(
      items.filter((item) => !item.key.endsWith("/_ready")).map((item) => item.size)
    );
  } catch {
    return "corrupt";
  }
  if (items.length === 0) return "missing";
  const ready = await store.get(`${prefix}_ready`);
  if (!ready) return "corrupt";
  if (text.decode(ready.body) !== `ok:${baseId}`) return "missing";
  const files = new Map<string, Uint8Array>();
  for (const item of items) {
    if (item.key.endsWith("/_ready")) continue;
    const object = await store.get(item.key);
    if (!object) return "corrupt";
    files.set(item.key.slice(prefix.length), object.body);
  }
  return files;
}

async function saveSession(
  store: BlobStore,
  siteId: string,
  baseId: string,
  files: Map<string, Uint8Array>
) {
  const prefix = sessionPrefix(siteId);
  for (const item of await store.list(prefix)) {
    const path = item.key.slice(prefix.length);
    if (path !== "_ready" && !files.has(path)) await store.delete(item.key);
  }
  for (const [path, body] of files) {
    await store.put(`${prefix}${path}`, body, "application/octet-stream");
  }
  await store.put(`${prefix}_ready`, encoder.encode(`ok:${baseId}`), "text/plain");
}

const text = new TextDecoder();
const encoder = new TextEncoder();

async function notify(db: Database, threadId: string) {
  try {
    await db.execute(sql`select pg_notify('flagstage_chat', ${threadId})`);
  } catch {
    // Drivers without NOTIFY still refresh from the 2 second poll.
  }
}

async function loadAccountSkills(db: Database, accountId: string | undefined): Promise<string> {
  if (!accountId) return "";
  const rows = await db.select().from(accountSkill).where(eq(accountSkill.accountId, accountId));
  return formatAccountSkills(
    rows
      .slice()
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((row) => ({ name: row.name, body: row.body }))
  );
}

/** What an edit changed, against the snapshot it started from. */
type Changes = {
  references?: Map<string, SourceEntry & { key: string }>;
  upserts: Map<string, Uint8Array>;
  removals: string[];
  /** Replaces the parent's facts about the tree when set. */
  meta?: Record<string, string>;
};

async function writeSnapshot(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  parentSnapshotId: string;
  parentManifest: SourceManifest;
  changes: Changes;
  createdBy?: string;
}): Promise<string> {
  const snapshotId = randomUUID();
  const prefix = snapshotPrefix(input.siteId, snapshotId);
  const parents = await input.db
    .select()
    .from(snapshot)
    .where(eq(snapshot.id, input.parentSnapshotId))
    .limit(1);
  const parentPrefix = parents[0]?.storagePrefix;
  const stored = await commitSourceDelta(input.store, {
    siteId: input.siteId,
    storagePrefix: prefix,
    parent: input.parentManifest,
    references: input.changes.references,
    upserts: input.changes.upserts,
    removals: input.changes.removals,
    meta: input.changes.meta
  });
  await materializeOutput({
    store: input.store,
    siteId: input.siteId,
    storagePrefix: prefix,
    previousStoragePrefix: parentPrefix
  });
  await input.db.insert(snapshot).values({
    id: snapshotId,
    siteId: input.siteId,
    parentSnapshotId: input.parentSnapshotId,
    kind: "edit",
    storagePrefix: prefix,
    fileCount: stored.fileCount,
    bytes: stored.bytes,
    createdBy: input.createdBy
  });
  return snapshotId;
}

/**
 * What an edit changed. A runner that reports `partial` already returns only
 * the files that differ. Another returns the whole workspace it was given, and
 * the difference is found by comparing each file with the snapshot's hash.
 */
function changesOf(
  outcome: Pick<GuardedEdit, "files" | "removed" | "partial">,
  staged: ReadonlyMap<string, Uint8Array>,
  source: WorkspaceSource
): Changes {
  if (outcome.partial) {
    return { upserts: new Map(outcome.files), removals: outcome.removed ?? [] };
  }
  const upserts = new Map<string, Uint8Array>();
  for (const [path, body] of outcome.files) {
    if (source.entries.get(path)?.hash !== hashBytes(body)) upserts.set(path, body);
  }
  const removals = [...staged.keys()].filter((path) => !outcome.files.has(path));
  return { upserts, removals };
}

/**
 * Put the analytics beacon on the pages an edit wrote, the way the site's
 * setting calls for. A snapshot records the setting it was written under. When
 * that matches, no other page needs touching. When it does not, because the
 * snapshot is older than the record or the setting changed, every page is
 * brought up to date once.
 */
async function withBeacon(input: {
  store: BlobStore;
  changes: Changes;
  parent: SourceManifest;
  source: WorkspaceSource;
  enabled: boolean;
  appOrigin: string;
  siteId: string;
}): Promise<Changes> {
  const stamp = analyticsStamp(input.enabled, input.appOrigin);
  const upserts = withAnalytics(
    input.changes.upserts,
    input.enabled,
    input.appOrigin,
    input.siteId
  );
  const references = new Map<string, SourceEntry & { key: string }>();
  if (input.parent.meta?.analytics !== stamp) {
    const removed = new Set(input.changes.removals);
    const others = [...input.source.entries.keys()].filter(
      (path) =>
        isBeaconPage(path) &&
        !input.parent.files[path]?.downloadType &&
        !upserts.has(path) &&
        !removed.has(path)
    );
    await mapLimit(others, SOURCE_CONCURRENCY, async (path) => {
      const body = await input.source.read(path);
      if (!body) return;
      const updated = withAnalytics(
        new Map([[path, body]]),
        input.enabled,
        input.appOrigin,
        input.siteId
      ).get(path);
      if (updated && Buffer.compare(updated, body) !== 0) {
        const hash = hashBytes(updated);
        const key = blobKey(blobPrefix(input.siteId), hash);
        await input.store.put(key, updated, "application/octet-stream");
        references.set(path, { key, hash, size: updated.length });
      }
    });
  }
  return {
    upserts,
    references,
    removals: input.changes.removals,
    meta: { ...input.parent.meta, analytics: stamp }
  };
}

/**
 * Write a new snapshot the same way a chat edit does, then point the draft at it.
 * Site skill saves use this so the file change shows up in version history.
 */
export async function commitSiteFiles(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  userId: string;
  updates: Map<string, Uint8Array>;
}): Promise<string> {
  const sites = await input.db.select().from(site).where(eq(site.id, input.siteId)).limit(1);
  const currentSite = sites[0];
  const listed = await input.db.select().from(snapshot).where(eq(snapshot.siteId, input.siteId));
  const baseId =
    currentSite?.draftSnapshotId ||
    currentSite?.currentSnapshotId ||
    listed.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime()).at(-1)?.id;
  if (!baseId) throw new Error("Import the site before editing skills.");
  const snaps = await input.db.select().from(snapshot).where(eq(snapshot.id, baseId)).limit(1);
  const prefix = snaps[0]?.storagePrefix;
  if (!prefix) throw new Error("Draft snapshot is missing.");
  const parentManifest = await loadSourceManifest(input.store, {
    siteId: input.siteId,
    storagePrefix: prefix
  });
  const upserts = new Map<string, Uint8Array>();
  for (const [path, body] of input.updates) {
    if (path.split("/").some((part) => part === ".." || part === "")) {
      throw new Error("Unsafe skill path.");
    }
    upserts.set(path, body);
  }
  const snapshotId = await writeSnapshot({
    db: input.db,
    store: input.store,
    siteId: input.siteId,
    parentSnapshotId: baseId,
    parentManifest,
    changes: { upserts, removals: [] },
    createdBy: input.userId
  });
  await input.db.update(site).set({ draftSnapshotId: snapshotId }).where(eq(site.id, input.siteId));
  return snapshotId;
}

export async function readSiteFiles(
  db: Database,
  store: BlobStore,
  siteId: string,
  /** Read only these paths. A caller that wants a few files should not read the site. */
  keep?: (path: string) => boolean
): Promise<Map<string, Uint8Array> | null> {
  const sites = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  const currentSite = sites[0];
  const baseId = currentSite?.draftSnapshotId || currentSite?.currentSnapshotId;
  if (!baseId) return null;
  const snaps = await db.select().from(snapshot).where(eq(snapshot.id, baseId)).limit(1);
  const prefix = snaps[0]?.storagePrefix;
  if (!prefix) return null;
  return readSourceFiles(store, prefix, keep);
}

export async function postMessage(input: {
  db: Database;
  store: BlobStore;
  siteId: string;
  userId: string;
  body: string;
  appOrigin: string;
  runner?: AgentRunner;
  commentOnly?: boolean;
  allowHold?: boolean;
  userRecorded?: boolean;
  deadlineMs?: number;
  continuation?: boolean;
  /** How much of a site the editor starts with. See `selectStaged`. */
  workspace?: { fullBelowPages?: number };
  /** Called with the live files an alert change wrote, so a CDN can drop them. */
  invalidate?: Parameters<typeof runAlertIntent>[0]["invalidate"];
}): Promise<{ threadId: string; reply: string; previewUrl?: string; continue?: boolean }> {
  const trust = checkTrust(input.body);
  const db = input.db;
  const existing = await db.select().from(thread).where(eq(thread.siteId, input.siteId)).limit(1);
  const threadId = existing[0]?.id ?? randomUUID();
  if (!existing[0]) {
    await db
      .insert(thread)
      .values({ id: threadId, siteId: input.siteId, title: "Changes", createdBy: input.userId });
  }
  if (!input.userRecorded) {
    await db.insert(message).values({
      id: randomUUID(),
      threadId,
      author: "user",
      userId: input.userId,
      body: input.body
    });
  }
  const finish = async (status: string, reply: string, previewUrl?: string) => {
    await db.update(thread).set({ status, updatedAt: new Date() }).where(eq(thread.id, threadId));
    await notify(db, threadId);
    return { threadId, reply, previewUrl };
  };
  if (input.commentOnly) {
    return { threadId, reply: "" };
  }
  if (!trust.ok) {
    await db
      .insert(message)
      .values({ id: randomUUID(), threadId, author: "system", body: trust.reason });
    return finish("open", trust.reason);
  }
  const sites = await db.select().from(site).where(eq(site.id, input.siteId)).limit(1);
  const currentSite = sites[0];
  const zone = currentSite?.timeZone || "UTC";
  const alertIntent = currentSite ? parseAlertPhrase(input.body, zone, new Date()) : null;
  if (alertIntent && currentSite) {
    const reply = await runAlertIntent({
      db,
      store: input.store,
      site: { id: currentSite.id, accountId: currentSite.accountId, timeZone: zone },
      userId: input.userId,
      intent: alertIntent,
      invalidate: input.invalidate
    });
    if (reply !== null) {
      await db
        .insert(message)
        .values({ id: randomUUID(), threadId, author: "system", body: reply });
      return finish("open", reply);
    }
  }
  const intent = parseSchedulePhrase(input.body, zone, new Date());
  if (intent && currentSite) {
    if (!(await mayChangeTimelineRow(db, input.userId, "publish", currentSite))) {
      const reply = "You need publish access to this site to schedule a publish or take one down.";
      await db
        .insert(message)
        .values({ id: randomUUID(), threadId, author: "system", body: reply });
      return finish("open", reply);
    }
    if (intent.action === "publish") {
      const snapshotId = currentSite.draftSnapshotId ?? currentSite.currentSnapshotId;
      const reply = snapshotId
        ? confirmSchedule(intent, zone)
        : "Import the site before scheduling a publish.";
      if (snapshotId) {
        await insertSchedule(input.db, {
          siteId: input.siteId,
          snapshotId,
          publishAt: intent.at,
          revertAt: null,
          actorUserId: input.userId,
          summary: input.body,
          timeZone: zone
        });
      }
      await input.db.insert(message).values({
        id: randomUUID(),
        threadId,
        author: "system",
        body: reply
      });
      return finish("open", reply);
    }
    const open = await input.db
      .select()
      .from(siteSchedule)
      .where(eq(siteSchedule.siteId, input.siteId));
    const target = open.find((row) => row.status === "scheduled" || row.status === "live");
    const reply = target
      ? confirmSchedule(intent, zone)
      : "There isn't a scheduled publish to take down.";
    if (target) {
      await input.db
        .update(siteSchedule)
        .set({ revertAt: intent.at, updatedAt: new Date() })
        .where(eq(siteSchedule.id, target.id));
      await armSchedule(target.id, intent.at, "revert").catch(() => undefined);
    }
    await input.db.insert(message).values({
      id: randomUUID(),
      threadId,
      author: "system",
      body: reply
    });
    return finish("open", reply);
  }
  const lockFresh =
    currentSite?.draftLockedAt != null &&
    Date.now() - currentSite.draftLockedAt.getTime() < LOCK_MS;
  if (currentSite?.draftLockedBy && currentSite.draftLockedBy !== input.userId && lockFresh) {
    const reply = "Someone else is editing this site.";
    await db.insert(message).values({ id: randomUUID(), threadId, author: "system", body: reply });
    return finish("open", reply);
  }
  const listed = await db.select().from(snapshot).where(eq(snapshot.siteId, input.siteId));
  const baseId =
    currentSite?.draftSnapshotId ||
    currentSite?.currentSnapshotId ||
    listed.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime()).at(-1)?.id;
  if (!baseId) {
    const reply = "Import the site before chatting.";
    await db.insert(message).values({ id: randomUUID(), threadId, author: "system", body: reply });
    return finish("open", reply);
  }
  const snaps = await db.select().from(snapshot).where(eq(snapshot.id, baseId)).limit(1);
  const prefix = snaps[0]?.storagePrefix;
  if (!prefix) throw new Error("Draft snapshot is missing.");
  await db
    .update(site)
    .set({ draftLockedBy: input.userId, draftLockedAt: new Date() })
    .where(eq(site.id, input.siteId));
  try {
    const session = await loadSession(input.store, input.siteId, baseId);
    const parent = await loadSourceManifest(input.store, {
      siteId: input.siteId,
      storagePrefix: prefix
    });
    const source = workspaceSource(input.store, parent);
    let request = input.body;
    let files: Map<string, Uint8Array>;
    if (session === "corrupt") {
      const recent = await db.select().from(message).where(eq(message.threadId, threadId));
      const summary = recent
        .slice(-8)
        .map((item) => `${item.author}: ${item.body}`)
        .join("\n");
      request = `The saved editor session was missing or unreadable. Continue from this transcript.\n${summary}\n\n${input.body}`;
      files = await stageFiles(source, selectStaged(source.entries, input.body, input.workspace));
    } else if (session !== "missing") {
      files = session;
    } else {
      files = await stageFiles(source, selectStaged(source.entries, input.body, input.workspace));
    }
    if (input.deadlineMs && input.deadlineMs - Date.now() < 60_000) {
      await saveSession(input.store, input.siteId, baseId, files);
      const reply = "Saving this turn and continuing in a new run.";
      await db
        .insert(message)
        .values({ id: randomUUID(), threadId, author: "system", body: reply });
      return { ...(await finish("queued", reply)), continue: true };
    }
    if (!input.runner) throw new Error("No editor is configured.");
    const editSettings = await getEditSettings(db);
    const accountSkills = await loadAccountSkills(db, currentSite?.accountId);
    let outcome: Awaited<ReturnType<typeof editWithinHandLimit>>;
    try {
      outcome = await editWithinHandLimit({
        runner: input.runner,
        files,
        request,
        limit: editSettings.handEditPageLimit,
        accountSkills,
        source
      });
    } catch (error) {
      const messageText = error instanceof Error ? error.message : "";
      if (input.deadlineMs && /timed out/i.test(messageText)) {
        await saveSession(input.store, input.siteId, baseId, files);
        const reply = "Saving this turn and continuing in a new run.";
        await db
          .insert(message)
          .values({ id: randomUUID(), threadId, author: "system", body: reply });
        return { ...(await finish("queued", reply)), continue: true };
      }
      throw error;
    }
    const tripped = outcome.toolLog.some((entry) => entry.mode === "refuse");
    if (!outcome.accepted) {
      const requestId = randomUUID();
      await db.insert(changeRequest).values({
        id: requestId,
        threadId,
        siteId: input.siteId,
        status: "ended",
        sourceSnapshotId: baseId,
        summary: input.body,
        usage: estimateUsage(input.body, files),
        toolLog: outcome.toolLog
      });
      const spoken = customerReply(outcome.reply);
      if (spoken) {
        await db
          .insert(message)
          .values({ id: randomUUID(), threadId, author: "system", body: spoken });
      }
      if (currentSite?.accountId) {
        await maybeAlertBudget(db, currentSite.accountId).catch(() => undefined);
      }
      return finish("open", spoken ?? "");
    }
    if (!outcome.changed) {
      if (tripped) {
        await db.insert(changeRequest).values({
          id: randomUUID(),
          threadId,
          siteId: input.siteId,
          status: "ended",
          sourceSnapshotId: baseId,
          summary: input.body,
          usage: estimateUsage(input.body, files),
          toolLog: outcome.toolLog
        });
      }
      const spoken = tripped ? customerReply(outcome.reply) : undefined;
      const reply = spoken ?? "Nothing needed changing.";
      await db
        .insert(message)
        .values({ id: randomUUID(), threadId, author: "system", body: reply });
      return finish("open", reply);
    }
    const changes = await withMoveRedirects(
      await withBeacon({
        store: input.store,
        changes: changesOf(outcome, files, source),
        parent,
        source,
        enabled: sites[0]?.analyticsEnabled !== false,
        appOrigin: input.appOrigin,
        siteId: input.siteId
      }),
      source
    );
    const resultId = await writeSnapshot({
      db,
      store: input.store,
      siteId: input.siteId,
      parentSnapshotId: baseId,
      parentManifest: parent,
      createdBy: input.userId,
      changes
    });
    await db.update(site).set({ draftSnapshotId: resultId }).where(eq(site.id, input.siteId));
    await input.store.put(
      `${sessionPrefix(input.siteId)}_ready`,
      encoder.encode("done"),
      "text/plain"
    );
    const requestId = randomUUID();
    await db.insert(changeRequest).values({
      id: requestId,
      threadId,
      siteId: input.siteId,
      status: "preview_ready",
      sourceSnapshotId: baseId,
      resultSnapshotId: resultId,
      summary: input.body,
      usage: estimateUsage(input.body, outcome.files),
      toolLog: outcome.toolLog
    });
    const token = randomBytes(18).toString("base64url");
    await db.insert(previewSession).values({
      id: randomUUID(),
      siteId: input.siteId,
      changeRequestId: requestId,
      snapshotId: resultId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    });
    const previewUrl = `${input.appOrigin}/preview/${token}`;
    const reply = "Preview updated";
    await db.insert(message).values({ id: randomUUID(), threadId, author: "system", body: reply });
    if (currentSite?.accountId) {
      await maybeAlertBudget(db, currentSite.accountId).catch(() => undefined);
    }
    return finish("preview_ready", reply, previewUrl);
  } finally {
    await db
      .update(site)
      .set({ draftLockedBy: null, draftLockedAt: null })
      .where(and(eq(site.id, input.siteId), eq(site.draftLockedBy, input.userId)));
  }
}

export async function undoEdit(db: Database, siteId: string): Promise<boolean> {
  const sites = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  const draftId = sites[0]?.draftSnapshotId;
  if (!draftId) return false;
  const snaps = await db.select().from(snapshot).where(eq(snapshot.id, draftId)).limit(1);
  const parent = snaps[0]?.parentSnapshotId;
  if (!parent || snaps[0]?.kind !== "edit") return false;
  await db.update(site).set({ draftSnapshotId: parent }).where(eq(site.id, siteId));
  return true;
}

export async function previewForToken(db: Database, token: string) {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const rows = await db
    .select()
    .from(previewSession)
    .where(eq(previewSession.tokenHash, tokenHash))
    .limit(1);
  const session = rows[0];
  if (!session || session.expiresAt.getTime() < Date.now() || session.status !== "ready")
    return null;
  return session;
}

export async function approveChange(input: {
  db: Database;
  store: BlobStore;
  changeRequestId: string;
  actorUserId: string;
  host?: string;
  hostMapPath?: string;
  runner?: AgentRunner;
  appOrigin?: string;
  /** The CDN invalidation for what the live sync changed. See `syncLive`. */
  invalidate?: (sync: LiveSync) => Promise<void>;
  /** Runs once the snapshot's output is built and before the site goes live. A throw keeps the old live tree. */
  beforeLive?: (storagePrefix: string) => Promise<void>;
  /** Times each phase. Left out, the phases run untimed. */
  step?: StepRunner;
}): Promise<
  | {
      ok: true;
      snapshotId: string;
      publicPrefix: string;
      /** What the live sync wrote and deleted, for the caller's cache invalidation. */
      live: LiveSync;
      checks: PublishChecks;
    }
  | { ok: false; reason: string }
> {
  const step = input.step ?? untimedSteps;
  const requests = await input.db
    .select()
    .from(changeRequest)
    .where(eq(changeRequest.id, input.changeRequestId))
    .limit(1);
  const request = requests[0];
  if (!request?.resultSnapshotId || !request.sourceSnapshotId || !request.summary) {
    return { ok: false, reason: "This change is not ready to publish." };
  }
  const sites = await input.db.select().from(site).where(eq(site.id, request.siteId)).limit(1);
  const live = sites[0]?.currentSnapshotId ?? null;
  let nextId = request.resultSnapshotId;
  let rebuiltLog: unknown;
  // The pointer already moved and the live files did not follow, so this is a retry that only syncs.
  const swappedBefore = live === request.resultSnapshotId;
  if (!swappedBefore && live !== request.sourceSnapshotId) {
    const summary = request.summary;
    const stopped = await step(
      "rebuild",
      async (): Promise<{ ok: false; reason: string } | undefined> => {
        if (!live) return { ok: false, reason: "There is no live snapshot to rebuild from." };
        const snaps = await input.db.select().from(snapshot).where(eq(snapshot.id, live)).limit(1);
        const prefix = snaps[0]?.storagePrefix;
        if (!prefix) return { ok: false, reason: "Live snapshot is missing." };
        if (!input.runner) return { ok: false, reason: "No editor is configured." };
        const parent = await loadSourceManifest(input.store, {
          siteId: request.siteId,
          storagePrefix: prefix
        });
        const source = workspaceSource(input.store, parent);
        const staged = await stageFiles(source, selectStaged(source.entries, summary));
        const editSettings = await getEditSettings(input.db);
        const accountSkills = await loadAccountSkills(input.db, sites[0]?.accountId);
        const outcome = await editWithinHandLimit({
          runner: input.runner,
          files: staged,
          request: summary,
          limit: editSettings.handEditPageLimit,
          accountSkills,
          source
        });
        if (!outcome.accepted || !outcome.changed) {
          if (outcome.toolLog.length > 0) {
            await input.db
              .update(changeRequest)
              .set({ toolLog: outcome.toolLog, updatedAt: new Date() })
              .where(eq(changeRequest.id, request.id));
          }
          if (outcome.accepted && !outcome.changed) {
            return { ok: false, reason: "Nothing needed changing." };
          }
          return {
            ok: false,
            reason: customerReply(outcome.reply) ?? "This change is not ready to publish."
          };
        }
        rebuiltLog = outcome.toolLog;
        const rebuilt = changesOf(outcome, staged, source);
        nextId = await writeSnapshot({
          db: input.db,
          store: input.store,
          siteId: request.siteId,
          parentSnapshotId: live,
          parentManifest: parent,
          changes: await withMoveRedirects(
            input.appOrigin
              ? await withBeacon({
                  store: input.store,
                  changes: rebuilt,
                  parent,
                  source,
                  enabled: sites[0]?.analyticsEnabled !== false,
                  appOrigin: input.appOrigin,
                  siteId: request.siteId
                })
              : rebuilt,
            source
          )
        });
        return undefined;
      }
    );
    if (stopped) return stopped;
  }
  const nextRows = await input.db.select().from(snapshot).where(eq(snapshot.id, nextId)).limit(1);
  const storagePrefix = nextRows[0]?.storagePrefix;
  if (!storagePrefix) return { ok: false, reason: "Draft snapshot is missing." };
  const liveRows = live
    ? await input.db.select().from(snapshot).where(eq(snapshot.id, live)).limit(1)
    : [];
  const fromPrefix = liveRows[0]?.storagePrefix ?? null;
  await step("build-output", () =>
    ensureOutput({
      store: input.store,
      siteId: request.siteId,
      storagePrefix,
      previousStoragePrefix: fromPrefix
    })
  );
  const checks = await step("review", () =>
    reviewStoredPublish({
      store: input.store,
      storagePrefix,
      previousStoragePrefix: fromPrefix,
      mode: "later"
    })
  );
  if (!swappedBefore) {
    const beforeLive = input.beforeLive;
    if (beforeLive) await step("edge-rules", () => beforeLive(storagePrefix));
    const switched = await step("switch", async () => {
      await notePublishChecks(input.db, request.siteId, checks);
      const swapped = await swapLive(input.db, request.siteId, live, nextId);
      if (!swapped) return false;
      await recordPublish({
        db: input.db,
        siteId: request.siteId,
        fromSnapshotId: live,
        toSnapshotId: nextId,
        actorUserId: input.actorUserId,
        kind: "publish"
      });
      return true;
    });
    if (!switched) {
      return { ok: false, reason: "The live site changed again. Refresh and try once more." };
    }
  }
  const syncedLive = await step("sync-live", () =>
    syncSiteLive(input.db, input.store, request.siteId, input.invalidate)
  );
  await input.db
    .update(changeRequest)
    .set({
      status: "published",
      resultSnapshotId: nextId,
      ...(rebuiltLog !== undefined ? { toolLog: rebuiltLog } : {}),
      updatedAt: new Date()
    })
    .where(eq(changeRequest.id, request.id));
  await input.db
    .update(previewSession)
    .set({ status: "expired" })
    .where(eq(previewSession.changeRequestId, request.id));
  if (input.host && input.hostMapPath) {
    writeHostMap(input.hostMapPath, input.host, syncedLive.publicPrefix);
  }
  return {
    ok: true,
    snapshotId: nextId,
    publicPrefix: syncedLive.publicPrefix,
    live: syncedLive,
    checks
  };
}

export function htmlOf(files: Map<string, Uint8Array>, suffix = "index.html"): string {
  const key = [...files.keys()].find((name) => name.endsWith(suffix));
  return key ? text.decode(files.get(key)) : "";
}
