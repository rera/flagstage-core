import { resolve } from "node:path";

// The shared URL points at the container CA. Only the web process needs
// the path inside the ZIP, before Next changes the working directory.
export async function webSecrets(ssm, prefix) {
  const database = prefix + "/database-url";
  const auth = prefix + "/auth-secret";
  const { Parameters } = await ssm.getParameters({
    Names: [database, auth],
    WithDecryption: true
  });
  const value = (name) => Parameters?.find((parameter) => parameter.Name === name)?.Value;
  const secret = value(auth);
  const connection = value(database);
  if (!secret || !connection) throw new Error("Missing web credentials");
  const url = new URL(connection);
  url.searchParams.set("sslmode", "verify-full");
  url.searchParams.set("sslrootcert", resolve("certs/rds-global-bundle.pem"));
  return { DATABASE_URL: url.href, BETTER_AUTH_SECRET: secret };
}
