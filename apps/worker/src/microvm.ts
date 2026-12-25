import { LambdaMicrovmsClient, TerminateMicrovmCommand } from "@aws-sdk/client-lambda-microvms";
import { SSM } from "@aws-sdk/client-ssm";
import { importServer } from "./import-server";

// Initialize credentials and database connections only after snapshot restore.
importServer(
  async ({ environment }) => {
    const prefix = process.env.PARAMETER_PREFIX;
    const names = [prefix + "/database-url", prefix + "/auth-secret"];
    const { Parameters } = await new SSM({ region: process.env.S3_REGION }).getParameters({
      Names: names,
      WithDecryption: true
    });
    const [database, secret] = names.map((name) => Parameters?.find((p) => p.Name === name)?.Value);
    if (!database || !secret) throw new Error("Missing import credentials");
    Object.assign(process.env, environment, { DATABASE_URL: database, BETTER_AUTH_SECRET: secret });
    await import("./main");
  },
  async (microvmIdentifier) => {
    await new LambdaMicrovmsClient({ region: process.env.S3_REGION }).send(
      new TerminateMicrovmCommand({ microvmIdentifier })
    );
  }
).listen(8080, "0.0.0.0");
