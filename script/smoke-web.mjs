import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const cwd = realpathSync(process.argv[2]);
function extractedSize(directory) {
  let bytes = 0;
  for (const name of readdirSync(directory)) {
    const file = join(directory, name);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) assert(realpathSync(file).startsWith(cwd + "/"), name);
    bytes += stat.isDirectory() ? extractedSize(file) : stat.size;
  }
  return bytes;
}
const bytes = extractedSize(cwd);
assert(bytes < 512_000_000, "Web ZIP must extract to less than 512 MB");
console.log(`Extracted ${bytes} bytes`);
const sharp = createRequire(join(cwd, "node_modules/.pnpm/index.js"))("sharp");
await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } })
  .png()
  .toBuffer();

const { Client } = createRequire(new URL("../apps/web/package.json", import.meta.url))("pg");
const database = new URL(process.env.WEB_SMOKE_DATABASE_URL);
assert(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
const admin = new Client({ connectionString: database.href });
const name = "web_smoke_" + randomBytes(10).toString("hex");
await admin.connect();
try {
  await admin.query("CREATE DATABASE " + name);
  database.pathname = "/" + name;
  try {
    await checkServer();
  } finally {
    await admin.query("DROP DATABASE " + name + " WITH (FORCE)");
  }
} finally {
  await admin.end();
}

async function checkServer() {
  const endpoint = "127.0.0.1:31842";
  const origin = "http://" + endpoint;
  const app = spawn(process.execPath, ["index.js"], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
    env: {
      AWS_LAMBDA_HTTP_ENDPOINT: endpoint,
      PUBLISH_TASK_DEFINITION: "smoke-test",
      FS_STORAGE_DIR: join(cwd, "..", "storage"),
      DATABASE_URL: database.href,
      APP_URL: origin,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      NEXT_TELEMETRY_DISABLED: "1"
    }
  });
  let output = "";
  app.stdout.on("data", (chunk) => {
    output += chunk;
  });
  const get = (path, options) =>
    fetch(origin + path, { signal: AbortSignal.timeout(15000), redirect: "error", ...options });
  try {
    for (let i = 0; ; i++) {
      assert.equal(app.exitCode, null, "Standalone process stopped");
      try {
        const health = await get("/api/health");
        assert((await health.json()).ok);
        break;
      } catch (error) {
        if (i >= 120) throw error;
        await sleep(250);
      }
    }
    const ready = await get("/api/ready");
    assert((await ready.json()).ok);
    const page = await get("/sign-in");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<form/);
    const asset = html.match(/"(\/_next\/static\/[^"]+\.css)"/)[1];
    assert((await get(asset)).ok);

    const bootstrap = output.match(/\/bootstrap\?token=[\w-]+/);
    assert(bootstrap, "No first-admin link");
    const login = await get(bootstrap[0], { redirect: "manual" });
    assert.equal(login.headers.get("location"), origin + "/accounts");
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const site = randomUUID();
    const account = randomUUID();
    const db = new Client({ connectionString: database.href });
    await db.connect();
    try {
      await db.query("INSERT INTO account (id,name,slug) VALUES ($1,'Acme','acme')", [account]);
      await db.query("INSERT INTO site (id,name,slug,account_id) VALUES ($1,'Docs','docs',$2)", [
        site,
        account
      ]);
    } finally {
      await db.end();
    }
    // The event stream stays open for a minute. A buffered response times out.
    const events = await get("/api/sites/" + site + "/events", { headers: { cookie } });
    assert.match(events.headers.get("content-type"), /text\/event-stream/);
    const reader = events.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /^data: /);
    await reader.cancel();
    console.log("Web UI, static assets, readiness, sign-in and streaming passed");
  } finally {
    app.kill("SIGKILL");
  }
}
