import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { publishRun, site, type Database } from "@flagstage/db";
import { MemoryBlobStore } from "@flagstage/storage";

import { testDatabase } from "./test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as Database,
  lines: [] as Array<{ level: string; fields: Record<string, unknown>; message?: string }>,
  hostMap: vi.fn(),
  approveImport: vi.fn(),
  edgeRedirects: vi.fn()
}));

vi.mock("./guard", () => ({ database: () => state.db }));
vi.mock("./dispatch", () => ({ editor: () => undefined }));
vi.mock("./site-host", () => ({ liveHost: (slug: string) => `${slug}.sites.example.com` }));
vi.mock("./publish-edge", () => ({
  publishHostMap: state.hostMap,
  edgeRulesCheck: () => undefined,
  publishEdgeRedirects: state.edgeRedirects,
  invalidateLive: async () => undefined
}));
vi.mock("@flagstage/importer", () => ({ approveImport: state.approveImport }));
vi.mock("@flagstage/agent", () => ({ approveChange: vi.fn() }));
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

async function siteStatus(siteId: string) {
  const rows = await state.db.select().from(site).where(eq(site.id, siteId)).limit(1);
  return rows[0]?.status;
}

beforeEach(() => {
  state.lines.length = 0;
  state.hostMap.mockReset().mockResolvedValue(undefined);
  state.edgeRedirects.mockReset().mockResolvedValue(undefined);
  state.approveImport
    .mockReset()
    .mockResolvedValue({ ok: true, publicPrefix: "live/site/", checks: {} });
});

describe("a go-live publish", () => {
  it("returns once the run is recorded, then goes live in the background", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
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
      input: { snapshotId: "snap-1" },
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
      expect.objectContaining({ siteId, snapshotId: "snap-1", host: "docs.sites.example.com" })
    );
    expect(state.hostMap).toHaveBeenCalledWith("docs.sites.example.com", "live/site/", siteId);
  });

  it("coalesces a double click into one publish", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;

    const first = await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
      actorUserId: "user-1"
    });
    const second = await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
      actorUserId: "user-1"
    });
    const rows = await settled(siteId);

    expect(first.ok && second.ok && first.runId === second.runId).toBe(true);
    expect(rows).toHaveLength(1);
    expect(state.approveImport).toHaveBeenCalledTimes(1);
  });

  it("fails the publish when the host mapping fails, and Retry runs it again", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    state.hostMap.mockRejectedValueOnce(new Error("kvs: throttled"));

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
      actorUserId: "user-1"
    });
    const [failed] = await settled(siteId);

    expect(failed).toMatchObject({ status: "failed", step: "host-map" });
    expect(failed?.error).toContain("could not be updated at the edge");
    expect(failed?.error).not.toContain("kvs");
    expect(await siteStatus(siteId)).toBe("preview");
    const failure = state.lines.find((line) => line.level === "error");
    expect(failure?.fields).toMatchObject({ siteId, FailedPublishes: 1 });

    const retry = await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
      actorUserId: "user-1"
    });
    const rows = await settled(siteId);

    expect(retry).toMatchObject({ ok: true, coalesced: false });
    expect(rows.map((row) => row.status).sort()).toEqual(["failed", "succeeded"]);
    expect(await siteStatus(siteId)).toBe("live");
  });

  it("ends as blocked, not failed, when the publish checks refuse it", async () => {
    const { db, siteId } = await testDatabase({ status: "preview" });
    state.db = db;
    state.approveImport.mockResolvedValue({ ok: false, publicPrefix: "live/site/", checks: {} });

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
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
    state.edgeRedirects.mockRejectedValue(new Error("AccessDenied: arn:aws:kvs:secret"));

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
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

    await requestPublish({
      siteId,
      kind: "go-live",
      input: { snapshotId: "snap-1" },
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
      input: { snapshotId: "snap-1" },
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

describe("a run that is not queued", () => {
  it("does nothing", async () => {
    const { db, siteId } = await testDatabase({ status: "live" });
    state.db = db;

    await runPublishJob("missing-run");

    expect(await db.select().from(publishRun).where(eq(publishRun.siteId, siteId))).toHaveLength(0);
  });
});
