import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

import type { Database } from "@flagstage/db";
import * as schema from "@flagstage/db";
import { account, site } from "@flagstage/db";

/** An in-memory Postgres with every migration applied, one account, and one site. */
export async function testDatabase(site_: { status?: string; sourceUrl?: string } = {}) {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/drizzle");
  for (const file of readdirSync(root)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      const query = statement.trim();
      if (query) await client.exec(query);
    }
  }
  const db = drizzle(client, { schema }) as unknown as Database;
  const accountId = randomUUID();
  const siteId = randomUUID();
  await db.insert(account).values({ id: accountId, name: "Acme", slug: "acme" });
  await db.insert(site).values({
    id: siteId,
    accountId,
    name: "Docs",
    slug: "docs",
    sourceUrl: site_.sourceUrl ?? "https://example.com",
    status: site_.status ?? "failed"
  });
  return { db, accountId, siteId };
}
