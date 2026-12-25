import { loadConfig } from "@flagstage/config";
import { createDb } from "@flagstage/db";
import { ensurePlugins, failStalePublishRuns } from "@flagstage/publish";
import { maintenance, tickSchedules } from "./boot";
import { database } from "./database";
import { runPublishJob } from "./publish-job";

async function runMaintenance() {
  // Scheduler can deliver twice or overlap a long sync. Keep the session lock
  // until all work settles so two workers cannot count the same visits.
  const { pool } = createDb(loadConfig().DATABASE_URL);
  const client = await pool.connect();
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(8420261113) AS acquired");
    if (!lock.rows[0].acquired) return;
    const results = await Promise.allSettled([
      failStalePublishRuns(database()),
      tickSchedules(),
      maintenance()
    ]);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  } finally {
    client.release(true);
    await pool.end();
  }
}

await ensurePlugins();
const runId = process.argv[2];
if (runId) await runPublishJob(runId);
else await runMaintenance();
