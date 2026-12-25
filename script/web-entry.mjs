import { SSM } from "@aws-sdk/client-ssm";
import { webSecrets } from "./web-secrets.mjs";

async function start() {
  const env = process.env;
  [env.HOSTNAME, env.PORT] = env.AWS_LAMBDA_HTTP_ENDPOINT.split(":");
  if (env.PARAMETER_PREFIX) {
    Object.assign(env, await webSecrets(new SSM(), env.PARAMETER_PREFIX));
  }
  await import("./apps/web/server.js");
}

start().catch(() => {
  console.error(
    "Web initialization failed. Check the endpoint, parameters and standalone package."
  );
  process.exit(1);
});
