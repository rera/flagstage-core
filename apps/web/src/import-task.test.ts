import { it, expect, vi } from "vitest";
import { importRun } from "@flagstage/db";
import { testDatabase } from "./test-database";
import { describeImportTask, reconcileImports } from "./import-task";
const send = vi.hoisted(() => vi.fn());
vi.mock("@aws-sdk/client-lambda-microvms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-lambda-microvms")>()),
  LambdaMicrovmsClient: class {
    send = send;
  }
}));
it("distinguishes missing, stopped and transient lookup failures", async () => {
  send
    .mockResolvedValueOnce({ state: "TERMINATED", stateReason: "expired" })
    .mockRejectedValueOnce(Object.assign(Error(), { name: "ResourceNotFoundException" }))
    .mockRejectedValueOnce(Error("throttled"));
  expect(await describeImportTask("vm")).toEqual({ state: "stopped", reason: "expired" });
  expect(await describeImportTask("vm")).toEqual({ state: "missing" });
  await expect(describeImportTask("vm")).rejects.toThrow("throttled");
});
it("keeps a multi-hour crawl running and recovers unfinished dispatch and cleanup", async () => {
  const { db, siteId } = await testDatabase();
  const row = {
    siteId,
    sourceUrl: "https://example.org",
    createdAt: new Date(Date.now() - 7200000)
  };
  await db.insert(importRun).values([
    { ...row, id: "a", taskArn: "active", status: "running" },
    { ...row, id: "b", taskArn: "done", status: "preview", updatedAt: row.createdAt },
    { ...row, id: "c", status: "queued" },
    { ...row, id: "d", taskArn: "saving", status: "preview" },
    { ...row, id: "e", taskArn: "cleaning", status: "failed" }
  ]);
  send.mockReset().mockResolvedValue({ state: "RUNNING" });
  await reconcileImports(db);
  const rows = await db.select().from(importRun);
  expect(rows.find((r) => r.id === "a")?.status).toBe("running");
  expect(rows.find((r) => r.id === "b")?.taskArn).toBeNull();
  expect(rows.find((r) => r.id === "d")?.taskArn).toBe("saving");
  expect(rows.find((r) => r.id === "e")?.taskArn).toBe("cleaning");
  expect(rows.find((r) => r.id === "c")?.status).toBe("failed");
  expect(
    send.mock.calls
      .filter(([c]) => c.constructor.name === "TerminateMicrovmCommand")
      .map(([c]) => c.input)
  ).toEqual([{ microvmIdentifier: "done" }]);
});
it("only terminates old, unrecorded workers of this image", async () => {
  const { db } = await testDatabase();
  vi.stubEnv("IMPORT_IMAGE", "image");
  try {
    const vm = { imageArn: "image", startedAt: new Date(0), state: "RUNNING", microvmId: "lost" };
    send
      .mockReset()
      .mockResolvedValueOnce({
        items: [
          { ...vm, microvmId: "new", startedAt: new Date() },
          { ...vm, imageArn: "other" }
        ],
        nextToken: "more"
      })
      .mockResolvedValueOnce({ items: [vm] });
    await reconcileImports(db);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2]?.[0].input).toEqual({ microvmIdentifier: "lost" });
  } finally {
    vi.unstubAllEnvs();
  }
});
