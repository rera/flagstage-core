import { eq } from "drizzle-orm";

import { previewForToken } from "@flagstage/agent";
import { loadConfig } from "@flagstage/config";
import { can, loadGrants } from "@flagstage/core";
import { site, snapshot } from "@flagstage/db";
import { createBlobStore } from "@flagstage/storage";

import { edgeActionFor } from "../../../../src/edge-serve";

import { currentSession } from "../../../../src/auth";
import { database } from "../../../../src/guard";
import { servePublicFile } from "../../../../src/public-file";

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string; path?: string[] }> }
) {
  const { token, path } = await context.params;
  const authSession = await currentSession();
  if (!authSession?.user) {
    return Response.redirect(new URL("/sign-in", loadConfig().APP_URL));
  }
  const db = database();
  const session = await previewForToken(db, token);
  if (!session) return new Response("This preview has expired.", { status: 404 });
  const sites = await db.select().from(site).where(eq(site.id, session.siteId)).limit(1);
  const accountId = sites[0]?.accountId;
  const grants = await loadGrants(db, authSession.user.id);
  const allowed =
    accountId != null &&
    can(
      {
        id: authSession.user.id,
        orgRole: grants.orgRole,
        disabled: grants.disabled,
        memberships: grants.memberships,
        siteGrants: grants.siteGrants
      },
      "site.read",
      { accountId, siteId: session.siteId }
    );
  if (!allowed) return new Response("Not found", { status: 404 });
  const snaps = await db
    .select()
    .from(snapshot)
    .where(eq(snapshot.id, session.snapshotId))
    .limit(1);
  const storagePrefix = snaps[0]?.storagePrefix;
  if (!storagePrefix) return new Response("Not found", { status: 404 });
  const store = createBlobStore(loadConfig());
  let requestPath = path && path.length > 0 ? `/${path.join("/")}` : "/";
  const action = await edgeActionFor(store, storagePrefix, request, requestPath);
  if (action?.type === "redirect") {
    return Response.redirect(new URL(`/preview/${token}${action.to}`, request.url), action.status);
  }
  if (action?.type === "rewrite") requestPath = action.path;
  const object = await servePublicFile(store, storagePrefix, requestPath);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(object.body), {
    headers: { "content-type": object.contentType }
  });
}
