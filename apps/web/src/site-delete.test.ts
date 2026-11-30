import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import {
  account,
  analyticsDaily,
  changeRequest,
  formSubmission,
  importRun,
  leadForm,
  message,
  publishEvent,
  site,
  siteAlert,
  siteDomain,
  siteMembership,
  siteSchedule,
  snapshot,
  thread,
  user
} from "@flagstage/db";
import { MemoryBlobStore } from "@flagstage/storage";

import { deleteSite } from "./site-delete";
import { testDatabase } from "./test-database";

async function populate() {
  const { db, siteId, accountId } = await testDatabase({ status: "preview" });
  const userId = randomUUID();
  const snapshotId = randomUUID();
  const runId = randomUUID();
  const threadId = randomUUID();
  const formId = randomUUID();
  await db.insert(user).values({ id: userId, name: "Pat", email: "pat@example.com" });
  await db.insert(siteMembership).values({ id: randomUUID(), siteId, userId, role: "owner" });
  await db.insert(importRun).values({
    id: runId,
    siteId,
    sourceUrl: "https://example.com",
    status: "succeeded"
  });
  await db.insert(snapshot).values({
    id: snapshotId,
    siteId,
    kind: "import",
    storagePrefix: `snapshots/${siteId}/${snapshotId}`
  });
  await db.insert(siteSchedule).values({
    id: randomUUID(),
    siteId,
    snapshotId,
    revertToSnapshotId: snapshotId,
    publishAt: new Date()
  });
  await db.insert(publishEvent).values({
    id: randomUUID(),
    siteId,
    toSnapshotId: snapshotId,
    kind: "publish"
  });
  await db.insert(siteAlert).values({ siteId, id: "a1", message: "Closed today" });
  await db.insert(siteDomain).values({ id: randomUUID(), siteId, hostname: "www.example.com" });
  await db.insert(thread).values({ id: threadId, siteId, title: "Edit" });
  await db.insert(message).values({ id: randomUUID(), threadId, author: "user", body: "Hello" });
  await db.insert(changeRequest).values({ id: randomUUID(), threadId, siteId, status: "applied" });
  await db.insert(leadForm).values({ id: formId, siteId, formKey: "contact", name: "Contact" });
  await db
    .insert(formSubmission)
    .values({ id: randomUUID(), leadFormId: formId, siteId, fields: {} });
  await db
    .insert(analyticsDaily)
    .values({ id: randomUUID(), siteId, day: "2026-01-01", path: "/" });

  const store = new MemoryBlobStore();
  const bytes = new Uint8Array([1]);
  const owned = [
    `snapshots/${siteId}/${snapshotId}/out/index.html`,
    `media/${siteId}/logo.png`,
    `blobs/${siteId}/ab/abcdef`,
    `live/${siteId}/index.html`,
    `live/${siteId}/about/index.html`,
    `live-state/${siteId}.json`,
    `plugin-state/${siteId}/search.json`,
    `embed-cache/${siteId}.json`,
    `imports/${runId}/progress.json`
  ];
  const others = ["live/other-site/index.html", "snapshots/other-site/s/out/index.html"];
  for (const key of [...owned, ...others]) await store.put(key, bytes);
  return { db, store, siteId, accountId, owned, others };
}

describe("deleting a site", () => {
  it("removes the site, every dependent row, and its stored files", async () => {
    const { db, store, siteId, accountId, owned, others } = await populate();
    const invalidate = vi.fn().mockResolvedValue(undefined);

    const outcome = await deleteSite({ db, store, siteId, invalidate });

    expect(outcome).toEqual({ ok: true, cleanupFailures: 0 });
    expect(await db.select().from(site).where(eq(site.id, siteId))).toHaveLength(0);
    for (const table of [
      siteMembership,
      importRun,
      snapshot,
      siteSchedule,
      publishEvent,
      siteAlert,
      siteDomain,
      thread,
      changeRequest,
      leadForm,
      formSubmission,
      analyticsDaily
    ]) {
      expect(await db.select().from(table).where(eq(table.siteId, siteId))).toHaveLength(0);
    }
    expect(await db.select().from(message)).toHaveLength(0);
    expect(await db.select().from(account).where(eq(account.id, accountId))).toHaveLength(1);
    expect(await db.select().from(user)).toHaveLength(1);
    for (const key of owned) expect(await store.get(key)).toBeNull();
    for (const key of others) expect(await store.get(key)).not.toBeNull();
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ publicPrefix: `live/${siteId}/` })
    );
  });

  it("refuses while an import may still finish, and removes nothing", async () => {
    const { db, store, siteId, owned } = await populate();
    await db.insert(importRun).values({
      id: randomUUID(),
      siteId,
      sourceUrl: "https://example.com",
      status: "running",
      taskArn: "arn:task/1"
    });

    expect(await deleteSite({ db, store, siteId })).toEqual({ ok: false, reason: "importing" });

    expect(await db.select().from(site).where(eq(site.id, siteId))).toHaveLength(1);
    for (const key of owned) expect(await store.get(key)).not.toBeNull();
  });

  it("still deletes the site when clearing files fails, and reports it", async () => {
    const { db, store, siteId } = await populate();
    vi.spyOn(store, "list").mockRejectedValue(new Error("storage down"));

    const outcome = await deleteSite({ db, store, siteId });

    expect(outcome.ok && outcome.cleanupFailures > 0).toBe(true);
    expect(await db.select().from(site).where(eq(site.id, siteId))).toHaveLength(0);
  });

  it("reports a site that is already gone", async () => {
    const { db, store } = await populate();
    expect(await deleteSite({ db, store, siteId: "missing" })).toEqual({
      ok: false,
      reason: "missing"
    });
  });
});
