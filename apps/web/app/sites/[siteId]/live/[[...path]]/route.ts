import { eq } from "drizzle-orm";

import { loadConfig } from "@flagstage/config";
import { can, loadGrants } from "@flagstage/core";
import { site, snapshot } from "@flagstage/db";
import { createBlobStore } from "@flagstage/storage";

import { servePreview } from "../../../../../src/edge-serve";

import { currentSession } from "../../../../../src/auth";
import { database } from "../../../../../src/guard";

export async function GET(
  request: Request,
  context: { params: Promise<{ siteId: string; path?: string[] }> }
) {
  const { siteId, path } = await context.params;
  const authSession = await currentSession();
  if (!authSession?.user) {
    return Response.redirect(new URL("/sign-in", loadConfig().APP_URL));
  }
  const db = database();
  const sites = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  const found = sites[0];
  if (!found) return new Response("Not found", { status: 404 });
  const grants = await loadGrants(db, authSession.user.id);
  const allowed = can(
    {
      id: authSession.user.id,
      orgRole: grants.orgRole,
      disabled: grants.disabled,
      memberships: grants.memberships,
      siteGrants: grants.siteGrants
    },
    "site.read",
    { accountId: found.accountId, siteId: found.id }
  );
  if (!allowed) return new Response("Not found", { status: 404 });
  const snapshotId = found.draftSnapshotId ?? found.currentSnapshotId;
  if (!snapshotId) return new Response("Not found", { status: 404 });
  const snaps = await db.select().from(snapshot).where(eq(snapshot.id, snapshotId)).limit(1);
  const storagePrefix = snaps[0]?.storagePrefix;
  if (!storagePrefix) return new Response("Not found", { status: 404 });
  const store = createBlobStore(loadConfig());
  const requestPath = path && path.length > 0 ? `/${path.join("/")}` : "/";
  return servePreview({
    store,
    storagePrefix,
    request,
    requestPath,
    base: `/sites/${siteId}/live`,
    headers: { "cache-control": "no-store" }
  });
}
