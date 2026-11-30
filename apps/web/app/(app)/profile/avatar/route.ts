import { readAvatar } from "@flagstage/auth";
import { loadConfig } from "@flagstage/config";
import { createBlobStore } from "@flagstage/storage";

import { currentSession } from "../../../../src/auth";
import { database } from "../../../../src/guard";

/** Serves the signed-in person's own avatar. There is no way to ask for anyone else's. */
export async function GET() {
  const session = await currentSession();
  if (!session?.user) return new Response("Not found", { status: 404 });
  const avatar = await readAvatar(database(), createBlobStore(loadConfig()), session.user.id);
  if (!avatar) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(avatar.body), {
    headers: {
      "content-type": avatar.contentType,
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff"
    }
  });
}
