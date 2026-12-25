import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { changeRequest, publishRun, site, snapshot, thread, type Database } from "@flagstage/db";
import { retryOf } from "@flagstage/publish";
import { MemoryBlobStore } from "@flagstage/storage";

import { testDatabase } from "./test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as Database,
  lines: [] as Array<{ level: string; fields: Record<string, unknown>; message?: string }>,
  send: vi.fn(),
  hostMap: vi.fn(),
  approveImport: vi.fn(),
  approveChange: vi.fn(),
  edgeRedirects: vi.fn()
}));

vi.mock("@aws-sdk/client-lambda", () => ({
  LambdaClient: class {
    send = state.send;
  },
  InvokeCommand: class {
    constructor(public input: unknown) {}
  }
}));
vi.mock("./database", () => ({ database: () => state.db }));
vi.mock("./dispatch", () => ({ editor: () => undefined }));
vi.mock("./site-host", () => ({ liveHost: (slug: string) => `${slug}.sites.example.com` }));
vi.mock("./publish-edge", () => ({
  publishHostMap: state.hostMap,
  edgeRulesCheck: () => undefined,
  publishEdgeRedirects: state.edgeRedirects,
  invalidateLive: async () => undefined
}));
vi.mock("@flagstage/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/publish")>()),
  ensureOutput: async () => undefined,
  reviewStoredPublish: async () => ({}),
  notePublishChecks: async () => undefined,
  rollbackTo: async () => ({ ok: true }),
  syncSiteLive: async () => ({
    publicPrefix: "live/site/",
    changed: [],
    removed: [],
    first: false,
    populated: true
  })
}));
vi.mock("@flagstage/importer", () => ({ approveImport: state.approveImport }));
vi.mock("@flagstage/agent", () => ({ approveChange: state.approveChange }));
vi.mock("@flagstage/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/storage")>()),
  createBlobStore: () => new MemoryBlobStore()
}));
vi.mock("@flagstage/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/config")>()),
  loadConfig: () => ({ FS_STORAGE_DIR: "/tmp/flagstage-job-test", APP_URL: "https://example.com" }),
  failureLogger: () => {
    const at = (level: string) => (fields: Record<string, unknown>, message?: string) =>
      state.lines.push({ level, fields, message });
    return { info: at("info"), warn: at("warn"), error: at("error") };
  }
}));

const { requestPublish, runPublishJob } = await import("./publish-job");

async function settled(siteId: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await state.db.select().from(publishRun).where(eq(publishRun.siteId, siteId));
    if (
      rows.length > 0 &&
      rows.every((row) => row.status !== "queued" && row.status !== "running")
    ) {
      return rows;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the publish never ended");
}

async function importSnapshot(siteId: string) {
  const id = randomUUID();
  await state.db
    .insert(snapshot)
    .values({ id, siteId, kind: "import", storagePrefix: `sites/${id}/` });
  return id;
}

/** A second site in the same database, with a snapshot and a change request of its own. */
async function otherSite(accountId: string) {
  const siteId = randomUUID();
  await state.db
    .insert(site)
    .values({ id: siteId, accountId, name: "Other", slug: "other", status: "live" });
  const snapshotId = await importSnapshot(siteId);
  const threadId = randomUUID();
  await state.db.insert(thread).values({ id: threadId, siteId, title: "Edits" });
  const changeRequestId = randomUUID();
  await state.db.insert(changeRequest).values({
    id: changeRequestId,
    threadId,
    siteId,
    status: "ready",
    sourceSnapshotId: snapshotId,
    resultSnapshotId: snapshotId,
    summary: "Change the title"
  });
  return { snapshotId, changeRequestId };
}

async function siteStatus(siteId: string) {
  const rows = await state.db.select().from(site).where(eq(site.id, siteId)).limit(1);
  return rows[0]?.status;
}

beforeEach(() => {
  state.lines.length = 0;
  state.hostMap.mockReset().mockResolvedValue(undefined);
  state.edgeRedirects.mockReset().mockResolvedValue(undefined);
  state.approveChange.mockReset();
  state.approveImport
    .mockReset()
    .mockResolvedValue({ ok: true, publicPrefix: "live/site/", checks: {} });
});

describe("a go-live publish", () => {
  it("returns once the run is recorded, then goes live in the background", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    const snapshotId = await importSnapshot(siteId);
    let release: () => void = () => undefined;
    state.approveImport.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, publicPrefix: "live/site/", checks: {} });
        })
    );

    const queued = await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId },
      actorUserId: "user-1"
    });

    expect(queued.ok).toBe(true);
    expect(await siteStatus(siteId)).toBe("publishing");
    await vi.waitFor(() => expect(state.approveImport).toHaveBeenCalled());
    const [running] = await state.db.select().from(publishRun).where(eq(publishRun.siteId, siteId));
    expect(running?.status).toBe("running");

    release();
    const [run] = await settled(siteId);

    expect(run).toMatchObject({ status: "succeeded", step: null });
    expect(await siteStatus(siteId)).toBe("live");
    expect(state.approveImport).toHaveBeenCalledWith(
      expect.objectContaining({ siteId, snapshotId, host: "docs.sites.example.com" })
    );
    expect(state.hostMap).toHaveBeenCalledWith("docs.sites.example.com", "live/site/", siteId);
  });

  it("coalesces a double click into one publish", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    const snapshotId = await importSnapshot(siteId);

    const first = await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId },
      actorUserId: "user-1"
    });
    const second = await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId },
      actorUserId: "user-1"
    });
    const rows = await settled(siteId);

    expect(first.ok && second.ok && first.runId === second.runId).toBe(true);
    expect(rows).toHaveLength(1);
    expect(state.approveImport).toHaveBeenCalledTimes(1);
  });

  it("fails the publish when the host mapping fails, and Retry runs only the host mapping", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    const snapshotId = await importSnapshot(siteId);
    state.approveImport.mockImplementation(async () => {
      await db.update(site).set({ currentSnapshotId: snapshotId }).where(eq(site.id, siteId));
      return { ok: true, publicPrefix: "live/site/", checks: {} };
    });
    state.hostMap.mockRejectedValueOnce(new Error("kvs: throttled"));

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId },
      actorUserId: "user-1"
    });
    const [failed] = await settled(siteId);

    expect(failed).toMatchObject({ status: "failed", step: "host-map" });
    expect(failed?.error).toContain("could not be updated at the edge");
    expect(failed?.error).not.toContain("kvs");
    expect(await siteStatus(siteId)).toBe("live");
    const failure = state.lines.find((line) => line.level === "error");
    expect(failure?.fields).toMatchObject({ siteId, FailedPublishes: 1 });

    const retry = retryOf(failed);
    expect(retry).toEqual({ kind: "host-map", input: {} });
    const queued = await requestPublish({
      siteId,
      ...retry!,
      actorUserId: "user-1"
    });
    const rows = await settled(siteId);

    expect(queued).toMatchObject({ ok: true, coalesced: false });
    expect(rows.map((row) => row.status).sort()).toEqual(["failed", "succeeded"]);
    expect(state.approveImport).toHaveBeenCalledTimes(1);
    expect(state.hostMap).toHaveBeenCalledTimes(2);
    expect(state.hostMap).toHaveBeenLastCalledWith(
      "docs.sites.example.com",
      `live/${siteId}/`,
      siteId
    );
    expect(await siteStatus(siteId)).toBe("live");
  });

  it("ends as blocked, not failed, when the publish checks refuse it", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    const snapshotId = await importSnapshot(siteId);
    state.approveImport.mockResolvedValue({ ok: false, publicPrefix: "live/site/", checks: {} });

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId },
      actorUserId: "user-1"
    });
    const [run] = await settled(siteId);

    expect(run?.status).toBe("blocked");
    expect(state.hostMap).not.toHaveBeenCalled();
    expect(await siteStatus(siteId)).toBe("preview");
    expect(state.lines.some((line) => line.level === "error")).toBe(false);
  });

  it("says which phase stopped when something else throws", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    const snapshotId = await importSnapshot(siteId);
    state.edgeRedirects.mockRejectedValue(new Error("AccessDenied: arn:aws:kvs:secret"));

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId },
      actorUserId: "user-1"
    });
    const [run] = await settled(siteId);

    expect(run).toMatchObject({ status: "failed", step: "edge-redirects" });
    expect(run?.error).toContain("Publishing redirects");
    expect(run?.error).not.toContain("arn:aws");
    expect(state.approveImport).not.toHaveBeenCalled();
  });

  it("logs every phase with its duration and the site id", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    const snapshotId = await importSnapshot(siteId);

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId },
      actorUserId: "user-1"
    });
    await settled(siteId);

    const steps = state.lines.filter((line) => line.message === "publish step");
    expect(steps.map((line) => line.fields.step)).toEqual(["edge-redirects", "host-map"]);
    for (const line of steps) {
      expect(line.fields).toMatchObject({ siteId, kind: "go-live", outcome: "ok" });
      expect(line.fields.durationMs).toEqual(expect.any(Number));
    }
  });
});

describe("a restore publish", () => {
  it("is refused while another publish is running", async () => {
    const { db, siteId } = await testDatabase({ status: "live" });
    state.db = db;
    let release: () => void = () => undefined;
    state.hostMap.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: await importSnapshot(siteId) },
      actorUserId: "user-1"
    });
    await vi.waitFor(() => expect(state.hostMap).toHaveBeenCalled());
    const refused = await requestPublish({
      siteId,
      kind: "restore",
      input: { snapshotId: "snap-0" },
      actorUserId: "user-1"
    });
    release();
    await settled(siteId);

    expect(refused).toEqual({ ok: false, reason: "busy" });
  });
});

describe("a host mapping failure", () => {
  async function liveSite() {
    const { db, accountId, siteId } = await testDatabase({ status: "live" });
    state.db = db;
    const live = await importSnapshot(siteId);
    await db.update(site).set({ currentSnapshotId: live }).where(eq(site.id, siteId));
    return { db, accountId, siteId, live };
  }

  it("fails a restore, and is retried without restoring again", async () => {
    const { siteId, live } = await liveSite();
    state.hostMap.mockRejectedValueOnce(new Error("kvs: throttled"));

    await requestPublish({
      siteId,
      kind: "restore",
      input: { snapshotId: live },
      actorUserId: "u"
    });
    const [failed] = await settled(siteId);

    expect(failed).toMatchObject({ kind: "restore", status: "failed", step: "host-map" });
    expect(failed?.error).toContain("could not be updated at the edge");
    expect(retryOf(failed)).toEqual({ kind: "host-map", input: {} });
  });

  it("fails an approved change, and is retried without approving it again", async () => {
    const { accountId, siteId } = await liveSite();
    const other = await otherSite(accountId);
    const threadId = randomUUID();
    await state.db.insert(thread).values({ id: threadId, siteId, title: "Edits" });
    const changeRequestId = randomUUID();
    await state.db.insert(changeRequest).values({
      id: changeRequestId,
      threadId,
      siteId,
      status: "ready",
      sourceSnapshotId: other.snapshotId,
      resultSnapshotId: other.snapshotId,
      summary: "Change the title"
    });
    state.approveChange.mockResolvedValue({ ok: true, publicPrefix: "live/site/" });
    state.hostMap.mockRejectedValueOnce(new Error("kvs: throttled"));

    await requestPublish({ siteId, kind: "change", input: { changeRequestId }, actorUserId: "u" });
    const [failed] = await settled(siteId);

    expect(failed).toMatchObject({ kind: "change", status: "failed", step: "host-map" });
    expect(retryOf(failed)).toEqual({ kind: "host-map", input: {} });
    expect(state.approveChange).toHaveBeenCalledTimes(1);
  });

  it("fails a draft publish and keeps the site live", async () => {
    const { db, siteId, live } = await liveSite();
    const draft = await importSnapshot(siteId);
    await db.update(site).set({ draftSnapshotId: draft }).where(eq(site.id, siteId));
    state.hostMap.mockRejectedValueOnce(new Error("kvs: throttled"));

    await requestPublish({ siteId, kind: "draft", input: { snapshotId: draft }, actorUserId: "u" });
    const [failed] = await settled(siteId);

    expect(failed).toMatchObject({ kind: "draft", status: "failed", step: "host-map" });
    expect(await siteStatus(siteId)).toBe("live");
    const [after] = await db.select().from(site).where(eq(site.id, siteId));
    expect(after?.currentSnapshotId).toBe(draft);
    expect(after?.currentSnapshotId).not.toBe(live);
    expect(retryOf(failed)).toEqual({ kind: "host-map", input: {} });
  });

  it("fails again, and can be retried again, when the retry fails too", async () => {
    const { siteId } = await liveSite();
    state.hostMap.mockRejectedValue(new Error("kvs: throttled"));

    await requestPublish({ siteId, kind: "host-map", actorUserId: "u" });
    const [first] = await settled(siteId);
    expect(first).toMatchObject({ kind: "host-map", status: "failed", step: "host-map" });

    await requestPublish({ siteId, ...retryOf(first)!, actorUserId: "u" });
    const rows = await settled(siteId);

    expect(rows.map((row) => row.status)).toEqual(["failed", "failed"]);
  });

  it("is refused for a site that is not live", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;

    await requestPublish({ siteId, kind: "host-map", actorUserId: "u" });
    const [run] = await settled(siteId);

    expect(run).toMatchObject({ status: "failed", error: expect.stringContaining("not live") });
    expect(state.hostMap).not.toHaveBeenCalled();
  });
});

describe("a publish naming another site's version or change", () => {
  it("fails without publishing it", async () => {
    const { db, accountId, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    const live = await importSnapshot(siteId);
    const other = await otherSite(accountId);

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: other.snapshotId },
      actorUserId: "user-1"
    });
    expect((await settled(siteId)).find((row) => row.kind === "go-live")).toMatchObject({
      status: "failed"
    });

    await db
      .update(site)
      .set({ status: "live", currentSnapshotId: live })
      .where(eq(site.id, siteId));
    for (const [kind, input] of [
      ["restore", { snapshotId: other.snapshotId }],
      ["change", { changeRequestId: other.changeRequestId }]
    ] as const) {
      await requestPublish({ siteId, kind, input, actorUserId: "user-1" });
      const rows = await settled(siteId);
      expect(rows.find((row) => row.kind === kind)).toMatchObject({ status: "failed" });
    }

    expect(state.approveImport).not.toHaveBeenCalled();
    expect(state.approveChange).not.toHaveBeenCalled();
    expect(state.hostMap).not.toHaveBeenCalled();
    const [after] = await db.select().from(site).where(eq(site.id, siteId));
    expect(after?.currentSnapshotId).toBe(live);
  });
});

describe("a run that is not queued", () => {
  it("does nothing", async () => {
    const { db, siteId } = await testDatabase({ status: "live" });
    state.db = db;

    await runPublishJob("missing-run");

    expect(await db.select().from(publishRun).where(eq(publishRun.siteId, siteId))).toHaveLength(0);
  });
});

describe("publishing from the Web Function", () => {
  beforeEach(() => {
    vi.stubEnv("PUBLISH_FUNCTION_NAME", "task");
    state.send.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("hands off once and leaves execution to the task", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    state.send.mockResolvedValue({ StatusCode: 202 });
    const input = {
      siteId,
      kind: "go-live" as const,
      input: { snapshotId: await importSnapshot(siteId) },
      actorUserId: "u"
    };
    const queued = await requestPublish(input);
    if (!queued.ok) throw Error("not queued");
    expect(await requestPublish(input)).toMatchObject({ coalesced: true });
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          FunctionName: "task",
          InvocationType: "Event",
          Payload: Buffer.from(JSON.stringify({ publishRunId: queued.runId }))
        })
      })
    );
    expect(state.approveImport).not.toHaveBeenCalled();
    await runPublishJob(queued.runId);
    expect((await settled(siteId))[0]?.status).toBe("succeeded");
  });

  it("keeps a claimed publish active when the invocation reply is lost", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    state.send.mockImplementationOnce(async ({ input }) => {
      const { publishRunId } = JSON.parse(input.Payload.toString());
      await db.update(publishRun).set({ status: "running" }).where(eq(publishRun.id, publishRunId));
      throw new Error("Connection reset");
    });
    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: await importSnapshot(siteId) },
      actorUserId: "u"
    });
    expect(await db.select().from(publishRun)).toMatchObject([
      { status: "running", finishedAt: null }
    ]);
    expect(await siteStatus(siteId)).toBe("publishing");
  });

  it("restores the preview when Lambda refuses the invocation", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    state.send.mockResolvedValue({ StatusCode: 429 });
    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: await importSnapshot(siteId) },
      actorUserId: "u"
    });
    expect((await settled(siteId))[0]?.status).toBe("failed");
    expect(await siteStatus(siteId)).toBe("preview");
  });
});
