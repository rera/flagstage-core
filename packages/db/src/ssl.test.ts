import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { pgConnectionConfig } from "./ssl";

const dir = mkdtempSync(join(tmpdir(), "flagstage-ssl-"));
const caPath = join(dir, "ca.pem");
const pem = "-----BEGIN CERTIFICATE-----\nMIIBexample\n-----END CERTIFICATE-----\n";
writeFileSync(caPath, pem);
const emptyPath = join(dir, "empty.pem");
writeFileSync(emptyPath, "not a certificate");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const local = "postgres://flagstage:flagstage@127.0.0.1:5432/flagstage";
const rds = "postgres://flagstage:s3cret@acme-db.abc.eu-west-1.rds.example.com:5432/flagstage";

describe("pgConnectionConfig without TLS", () => {
  it("leaves a plain URL unencrypted and unchanged", () => {
    expect(pgConnectionConfig(local, {})).toEqual({ connectionString: local, ssl: false });
  });

  it("keeps other query parameters", () => {
    expect(pgConnectionConfig(`${local}?application_name=web`, {})).toEqual({
      connectionString: `${local}?application_name=web`,
      ssl: false
    });
  });

  it("turns TLS off for sslmode=disable and removes the parameter", () => {
    expect(pgConnectionConfig(`${local}?sslmode=disable`, {})).toEqual({
      connectionString: local,
      ssl: false
    });
  });

  it("does not let PGSSLMODE in the environment decide for an explicit disable", () => {
    expect(pgConnectionConfig(`${local}?sslmode=disable`, { PGSSLMODE: "verify-full" }).ssl).toBe(
      false
    );
  });
});

describe("pgConnectionConfig with TLS", () => {
  it("verifies against the given root certificates and strips the TLS parameters", () => {
    const config = pgConnectionConfig(`${rds}?sslmode=verify-full&sslrootcert=${caPath}`, {});
    expect(config).toEqual({
      connectionString: rds,
      ssl: { ca: pem, rejectUnauthorized: true }
    });
  });

  it("keeps non-TLS parameters while stripping the TLS ones", () => {
    const config = pgConnectionConfig(
      `${rds}?application_name=web&sslmode=verify-full&sslrootcert=${caPath}&connect_timeout=5`,
      {}
    );
    expect(config.connectionString).toBe(`${rds}?application_name=web&connect_timeout=5`);
  });

  it("does not alter an encoded password", () => {
    const url = "postgres://flagstage:p%40ss%2Fword@db.example.com:5432/flagstage";
    expect(pgConnectionConfig(`${url}?sslmode=require`, {}).connectionString).toBe(url);
  });

  it("treats require and verify-ca as verify-full, never weaker", () => {
    for (const mode of ["require", "verify-ca", "verify-full"]) {
      expect(pgConnectionConfig(`${rds}?sslmode=${mode}&sslrootcert=${caPath}`, {}).ssl).toEqual({
        ca: pem,
        rejectUnauthorized: true
      });
    }
  });

  it("uses the system trust store when no root certificate is given", () => {
    expect(pgConnectionConfig(`${rds}?sslmode=verify-full`, {}).ssl).toEqual({
      rejectUnauthorized: true
    });
  });

  it("takes TLS settings from PGSSLMODE and PGSSLROOTCERT when the URL has none", () => {
    expect(pgConnectionConfig(rds, { PGSSLMODE: "verify-full", PGSSLROOTCERT: caPath })).toEqual({
      connectionString: rds,
      ssl: { ca: pem, rejectUnauthorized: true }
    });
  });

  it("prefers the URL over the environment", () => {
    const other = join(dir, "other.pem");
    writeFileSync(other, pem.replace("example", "other"));
    const config = pgConnectionConfig(`${rds}?sslmode=verify-full&sslrootcert=${caPath}`, {
      PGSSLROOTCERT: other
    });
    expect(config.ssl).toEqual({ ca: pem, rejectUnauthorized: true });
  });

  it("reads the legacy ssl=true parameter as require", () => {
    expect(pgConnectionConfig(`${rds}?ssl=true`, {})).toEqual({
      connectionString: rds,
      ssl: { rejectUnauthorized: true }
    });
    expect(pgConnectionConfig(`${local}?ssl=false`, {}).ssl).toBe(false);
  });
});

describe("pgConnectionConfig failures", () => {
  it.each(["prefer", "allow", "no-verify", "bogus"])(
    "rejects sslmode=%s instead of skipping verification",
    (mode) => {
      expect(() => pgConnectionConfig(`${rds}?sslmode=${mode}`, {})).toThrow(/not supported/);
    }
  );

  it("rejects ssl=no-verify", () => {
    expect(() => pgConnectionConfig(`${rds}?ssl=no-verify`, {})).toThrow(/not supported/);
  });

  it("rejects client certificate and libpq compatibility parameters", () => {
    for (const param of [
      "sslcert=/x",
      "sslkey=/x",
      "sslnegotiation=direct",
      "uselibpqcompat=true"
    ]) {
      expect(() => pgConnectionConfig(`${rds}?sslmode=verify-full&${param}`, {})).toThrow(
        /not supported/
      );
    }
  });

  it("fails when the root certificate file is missing", () => {
    expect(() =>
      pgConnectionConfig(`${rds}?sslmode=verify-full&sslrootcert=${join(dir, "missing.pem")}`, {})
    ).toThrow(/cannot be read/);
  });

  it("fails when the root certificate file holds no certificate", () => {
    expect(() =>
      pgConnectionConfig(`${rds}?sslmode=verify-full&sslrootcert=${emptyPath}`, {})
    ).toThrow(/no PEM certificate/);
  });

  it("does not put the password in an error", () => {
    try {
      pgConnectionConfig(`${rds}?sslmode=prefer`, {});
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("s3cret");
    }
  });
});
