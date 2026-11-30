import { can, type Principal } from "@flagstage/core";
import { site, snapshot } from "@flagstage/db";
import { eq } from "drizzle-orm";

import { database } from "./guard";
import { requestPublish } from "./publish-job";

/**
 * Ask for the site's draft to be published. The publish runs in the
 * background, so `ok` means it was recorded and started (or is already
 * running), not that the site is live. `busy` means a different publish for
 * this site is still running.
 */
export async function publishDraftFor(input: {
  principal: Principal;
  siteId: string;
  snapshotId: string;
}): Promise<"ok" | "denied" | "failed" | "busy"> {
  const db = database();
  const rows = await db.select().from(site).where(eq(site.id, input.siteId)).limit(1);
  const found = rows[0];
  if (
    !found ||
    !can(input.principal, "site.publish", { accountId: found.accountId, siteId: found.id })
  ) {
    return "denied";
  }
  const snaps = await db.select().from(snapshot).where(eq(snapshot.id, input.snapshotId)).limit(1);
  if (!found.currentSnapshotId || !snaps[0] || found.draftSnapshotId !== input.snapshotId) {
    return "failed";
  }
  const queued = await requestPublish({
    siteId: input.siteId,
    kind: "draft",
    input: { snapshotId: input.snapshotId },
    actorUserId: input.principal.id
  });
  if (queued.ok) return "ok";
  return queued.reason === "busy" ? "busy" : "failed";
}
