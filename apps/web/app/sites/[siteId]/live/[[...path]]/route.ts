import { eq } from "drizzle-orm";

import { loadConfig } from "@flagstage/config";
import { can, loadGrants } from "@flagstage/core";
import { site, snapshot } from "@flagstage/db";
import { createBlobStore } from "@flagstage/storage";

import { edgeActionFor } from "../../../../../src/edge-serve";

import { currentSession } from "../../../../../src/auth";
import { database } from "../../../../../src/guard";
import { servePublicFile } from "../../../../../src/public-file";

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
  let requestPath = path && path.length > 0 ? `/${path.join("/")}` : "/";
  const action = await edgeActionFor(store, storagePrefix, request, requestPath);
  if (action?.type === "redirect") {
    return Response.redirect(
      new URL(`/sites/${siteId}/live${action.to}`, request.url),
      action.status
    );
  }
  if (action?.type === "rewrite") requestPath = action.path;
  const object = await servePublicFile(store, storagePrefix, requestPath);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(object.body), {
    headers: { "content-type": object.contentType, "cache-control": "no-store" }
  });
}
