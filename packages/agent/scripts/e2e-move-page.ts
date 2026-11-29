import { eq } from "drizzle-orm";

import { createDb, user } from "@flagstage/db";
import { FsBlobStore } from "@flagstage/storage";

import { postMessage } from "../src/index";
import type { AgentRunner } from "../src/subprocess";

// The e2e has no editor model. This runs the real chat turn with a runner that
// moves one page, the way the editor would when someone changes a slug.
const [siteId, from, to] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
const storageDir = process.env.FS_STORAGE_DIR;
if (!siteId || !from || !to || !url || !storageDir) {
  throw new Error(
    "Usage: e2e-move-page.ts <siteId> <from> <to>, with DATABASE_URL and FS_STORAGE_DIR"
  );
}

const { db, pool } = createDb(url);
const admin = await db
  .select()
  .from(user)
  .where(eq(user.email, process.env.E2E_EMAIL ?? "e2e@example.com"))
  .limit(1);
const userId = admin[0]?.id;
if (!userId) throw new Error("The e2e user is missing.");

const runner: AgentRunner = {
  name: "subprocess",
  async edit(files) {
    const body = files.get(from);
    if (!body) throw new Error(`${from} is not in the site.`);
    const next = new Map(files);
    next.delete(from);
    next.set(to, body);
    return { changed: true, files: next };
  }
};

const result = await postMessage({
  db,
  store: new FsBlobStore(storageDir),
  siteId,
  userId,
  body: `Change the address of ${from} to ${to}`,
  appOrigin: process.env.APP_URL ?? "http://127.0.0.1:3100",
  runner
});
console.log(JSON.stringify({ reply: result.reply, previewUrl: result.previewUrl }));
await pool.end();
