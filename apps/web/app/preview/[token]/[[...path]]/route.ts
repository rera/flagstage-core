import { eq } from "drizzle-orm";

import { previewForToken } from "@flagstage/agent";
import { loadConfig } from "@flagstage/config";
import { can, loadGrants } from "@flagstage/core";
import { site, snapshot } from "@flagstage/db";
import { createBlobStore } from "@flagstage/storage";

import { servePreview } from "../../../../src/edge-serve";

import { currentSession } from "../../../../src/auth";
import { database } from "../../../../src/guard";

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
  const requestPath = path && path.length > 0 ? `/${path.join("/")}` : "/";
  return servePreview({
    store,
    storagePrefix,
    request,
    requestPath,
    base: `/preview/${token}`
  });
}
