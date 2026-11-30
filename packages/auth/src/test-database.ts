import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

import type { Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";

const migrations = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");

/** An in-memory Postgres with every migration applied. */
export async function testDatabase() {
  const client = new PGlite();
  for (const file of readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    for (const statement of readFileSync(join(migrations, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) await client.exec(statement);
    }
  }
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  return { db, close: () => client.close() };
}
