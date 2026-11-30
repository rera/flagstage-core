import { readFileSync } from "node:fs";

/**
 * What node-postgres needs to open a connection: the URL with its TLS parameters
 * removed, and the TLS options those parameters asked for.
 *
 * node-postgres reads `sslmode` and `sslrootcert` out of the URL itself, and a
 * URL parameter wins over an `ssl` option. Its handling of `sslmode` has also
 * changed between releases: `require` is verified like `verify-full` today and
 * was not before. So the parameters are read here, once, with fixed meaning, and
 * the driver never sees them.
 */
export type PgConnectionConfig = {
  connectionString: string;
  ssl: false | { ca?: string; rejectUnauthorized: true };
};

const SSL_PARAMS = new Set([
  "sslmode",
  "ssl",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "sslnegotiation",
  "uselibpqcompat"
]);

const UNSUPPORTED = new Set(["sslcert", "sslkey", "sslnegotiation", "uselibpqcompat"]);

function splitQuery(url: string): { base: string; params: Array<[string, string]>; raw: string[] } {
  const hash = url.indexOf("#");
  const withoutHash = hash === -1 ? url : url.slice(0, hash);
  const question = withoutHash.indexOf("?");
  if (question === -1) return { base: withoutHash, params: [], raw: [] };
  const raw = withoutHash
    .slice(question + 1)
    .split("&")
    .filter((part) => part !== "");
  const params = raw.map((part): [string, string] => {
    const equals = part.indexOf("=");
    const key = equals === -1 ? part : part.slice(0, equals);
    const value = equals === -1 ? "" : part.slice(equals + 1);
    return [decodeURIComponent(key), decodeURIComponent(value)];
  });
  return { base: withoutHash.slice(0, question), params, raw };
}

function modeOf(params: Map<string, string>, env: NodeJS.ProcessEnv): string | undefined {
  const mode = params.get("sslmode");
  if (mode !== undefined && mode !== "") return mode;
  const legacy = params.get("ssl");
  if (legacy === "true" || legacy === "1") return "require";
  if (legacy === "false" || legacy === "0") return "disable";
  if (legacy !== undefined && legacy !== "") return `ssl=${legacy}`;
  return env.PGSSLMODE || undefined;
}

function readCa(path: string): string {
  let pem: string;
  try {
    pem = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `The database URL asks for TLS with the root certificates in ${path}, which cannot be read: ${
        error instanceof Error ? error.message : "unknown error"
      }`
    );
  }
  if (!pem.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error(`${path} holds no PEM certificate, so it cannot verify the database server.`);
  }
  return pem;
}

/**
 * Resolves the TLS settings for a database URL.
 *
 * - No `sslmode` (and no `PGSSLMODE`), or `disable`: no TLS. This is local
 *   Postgres in Docker, and the tests.
 * - `require`, `verify-ca`, `verify-full`: TLS that checks the server certificate
 *   chain and its host name. The three do not differ. A mode that would check
 *   less than the driver does today is not offered.
 * - `sslrootcert` (or `PGSSLROOTCERT`) is a PEM file with the certificate
 *   authorities to trust, such as the Amazon RDS global bundle. Without it the
 *   system trust store applies.
 * - Anything else (`prefer`, `allow`, `no-verify`, client certificates) throws.
 *   Silently connecting without verification is the failure this guards against.
 */
export function pgConnectionConfig(
  databaseUrl: string,
  env: NodeJS.ProcessEnv = process.env
): PgConnectionConfig {
  const { base, params, raw } = splitQuery(databaseUrl);
  const values = new Map(params);

  for (const key of UNSUPPORTED) {
    if (values.has(key)) {
      throw new Error(`The database URL parameter "${key}" is not supported.`);
    }
  }

  const kept = raw.filter((_part, index) => !SSL_PARAMS.has(params[index]?.[0] ?? ""));
  const connectionString = kept.length > 0 ? `${base}?${kept.join("&")}` : base;

  const mode = modeOf(values, env);
  if (mode === undefined || mode === "disable") return { connectionString, ssl: false };
  if (mode !== "require" && mode !== "verify-ca" && mode !== "verify-full") {
    throw new Error(
      `The database sslmode "${mode}" is not supported. Use disable, require, verify-ca, or verify-full.`
    );
  }

  const rootCert = values.get("sslrootcert") || env.PGSSLROOTCERT || undefined;
  return {
    connectionString,
    ssl: rootCert
      ? { ca: readCa(rootCert), rejectUnauthorized: true }
      : { rejectUnauthorized: true }
  };
}
