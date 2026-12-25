import { loadConfig } from "@flagstage/config";
import { getDb } from "@flagstage/db";

export function database() {
  return getDb(loadConfig().DATABASE_URL);
}
