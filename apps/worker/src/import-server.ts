import { createServer } from "node:http";

export type Dispatch = { microvmId: string; environment: Record<string, string> };
const keys = [
  "IMPORT_SITE_ID",
  "IMPORT_RUN_ID",
  "SOURCE_URL",
  "IMPORT_SOURCE",
  "IMPORT_RENDER_CONCURRENCY",
  "IMPORT_RENDER_TIMEOUT_MS"
];

export function importServer(
  execute: (job: Dispatch) => Promise<void>,
  terminate: (id: string) => Promise<void>
) {
  let accepted: string | undefined;
  return createServer(async (req, res) => {
    const reply = (code: number) => res.writeHead(code).end();
    if (req.method === "POST" && req.url === "/aws/lambda-microvms/runtime/v1/ready")
      return reply(200);
    if (req.method !== "POST" || req.url !== "/import") return reply(404);
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536) return reply(413);
      }
      const job: Dispatch = JSON.parse(body);
      const env = job.environment;
      if (
        typeof job.microvmId !== "string" ||
        !job.microvmId ||
        !env.IMPORT_RUN_ID ||
        !env.IMPORT_SITE_ID ||
        !env.SOURCE_URL ||
        Object.entries(env).some(([key, value]) => !keys.includes(key) || typeof value !== "string")
      )
        return reply(400);
      if (accepted) return reply(accepted === env.IMPORT_RUN_ID ? 202 : 409);
      accepted = env.IMPORT_RUN_ID;
      reply(202);
      setImmediate(async () => {
        try {
          await execute(job);
        } catch {
          console.error("Import worker failed", accepted);
        } finally {
          await terminate(job.microvmId).catch(() =>
            console.error("MicroVM termination pending", accepted)
          );
        }
      });
    } catch {
      reply(400);
    }
  });
}
