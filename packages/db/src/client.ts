import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

import * as schema from "./schema";
import { pgConnectionConfig } from "./ssl";

export type Database = NodePgDatabase<typeof schema>;

export function createDb(databaseUrl: string): { db: Database; pool: pg.Pool } {
  const pool = new pg.Pool(pgConnectionConfig(databaseUrl));
  const db = drizzle(pool, { schema });
  return { db, pool };
}

let singleton: { db: Database; pool: pg.Pool } | undefined;

export function getDb(databaseUrl: string): Database {
  if (!singleton) {
    singleton = createDb(databaseUrl);
  }
  return singleton.db;
}
