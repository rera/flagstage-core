#!/usr/bin/env node
// Starts a built lambda image against a mock Lambda Runtime API and checks that the
// runtime interface client loads its native addon, loads the handler, takes one
// invocation, and reports an outcome for it. The handler cannot do real work here
// because there is no database, so an invocation error counts. An init error does
// not: it means the client or the handler module failed to load.
//
//   node script/check-lambda-image.mjs <image>
//
// Uses the image's own ENTRYPOINT, CMD, and ENV. Needs Docker on Linux, because the
// container shares the host network to reach the mock.

import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";

const image = process.argv[2];
if (!image) {
  console.error("usage: node script/check-lambda-image.mjs <image>");
  process.exit(2);
}

const container = `flagstage-lambda-check-${process.pid}`;
const timeoutMs = 90_000;
const requestId = "00000000-0000-4000-8000-000000000001";
const event = { siteId: "site", userId: "user", body: "hello" };

let finish;
const outcome = new Promise((resolve) => {
  finish = resolve;
});

const seen = [];
const server = createServer((req, res) => {
  const path = req.url ?? "";
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    seen.push(`${req.method} ${path}`);
    if (req.method === "GET" && path === "/2018-06-01/runtime/invocation/next") {
      res.writeHead(200, {
        "content-type": "application/json",
        "lambda-runtime-aws-request-id": requestId,
        "lambda-runtime-deadline-ms": String(Date.now() + 60_000),
        "lambda-runtime-invoked-function-arn":
          "arn:aws:lambda:local:000000000000:function:flagstage-check"
      });
      res.end(JSON.stringify(event));
      return;
    }
    res.writeHead(202, { "content-type": "application/json" });
    res.end("{}");
    if (path === "/2018-06-01/runtime/init/error") {
      finish({ ok: false, reason: `init error: ${body}` });
    } else if (path === `/2018-06-01/runtime/invocation/${requestId}/response`) {
      finish({ ok: true, reason: "the handler returned" });
    } else if (path === `/2018-06-01/runtime/invocation/${requestId}/error`) {
      finish({ ok: true, reason: `the handler ran and failed as expected: ${body.slice(0, 200)}` });
    }
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const child = spawn(
  "docker",
  [
    "run",
    "--rm",
    "--name",
    container,
    "--network",
    "host",
    "-e",
    `AWS_LAMBDA_RUNTIME_API=127.0.0.1:${port}`,
    "-e",
    "AWS_LAMBDA_FUNCTION_NAME=flagstage-check",
    "-e",
    "AWS_LAMBDA_FUNCTION_VERSION=$LATEST",
    "-e",
    "AWS_LAMBDA_FUNCTION_MEMORY_SIZE=1024",
    "-e",
    "AWS_LAMBDA_LOG_GROUP_NAME=/aws/lambda/flagstage-check",
    "-e",
    "AWS_LAMBDA_LOG_STREAM_NAME=check",
    "-e",
    "DATABASE_URL=postgres://flagstage:flagstage@127.0.0.1:1/flagstage",
    "-e",
    "BETTER_AUTH_SECRET=lambda-check-secret-that-is-long-enough",
    "-e",
    "APP_URL=http://127.0.0.1:3000",
    "-e",
    "STORAGE_DRIVER=fs",
    "-e",
    "FS_STORAGE_DIR=/tmp/flagstage-data",
    image
  ],
  { stdio: ["ignore", "pipe", "pipe"] }
);

let logs = "";
child.stdout.on("data", (chunk) => (logs += chunk));
child.stderr.on("data", (chunk) => (logs += chunk));
child.on("exit", (code) => {
  finish({
    ok: false,
    reason: `the container exited with code ${code} before an invocation finished`
  });
});

const timer = setTimeout(() => {
  finish({ ok: false, reason: `no invocation outcome within ${timeoutMs / 1000}s` });
}, timeoutMs);

const result = await outcome;
clearTimeout(timer);
spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
server.close();

if (!result.ok) {
  console.error(`FAIL: ${result.reason}`);
  console.error(`runtime API requests: ${seen.join(", ") || "none"}`);
  console.error(logs.split("\n").slice(-60).join("\n"));
  process.exit(1);
}
console.log(`OK: the runtime interface client started and ${result.reason}`);
process.exit(0);
