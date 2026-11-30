import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pgConnectionConfig } from "./ssl";

function hasOpenssl(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * A server that answers Postgres's SSL request and then does the TLS handshake.
 * It speaks nothing after that, so every connection ends in an error, but the
 * handshake is the part that decides whether the certificate was accepted.
 */
describe.skipIf(!hasOpenssl())("pg connects with the resolved TLS settings", () => {
  const dir = mkdtempSync(join(tmpdir(), "flagstage-handshake-"));
  const caPath = join(dir, "ca.pem");
  const otherCaPath = join(dir, "other.pem");
  let server: net.Server;
  let port = 0;
  const accepted: string[] = [];

  function certificate(name: string, subject: string) {
    const key = join(dir, `${name}.key`);
    const pem = join(dir, `${name}.pem`);
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"],
        ...["-keyout", key, "-out", pem, "-days", "2", "-subj", `/CN=${subject}`],
        ...["-addext", `subjectAltName=DNS:${subject}`]
      ],
      { stdio: "ignore" }
    );
    return { key: readFileSync(key), cert: readFileSync(pem) };
  }

  beforeAll(async () => {
    const serverCert = certificate("server", "localhost");
    writeFileSync(caPath, serverCert.cert);
    writeFileSync(otherCaPath, certificate("other", "other.example.com").cert);
    server = net.createServer((socket) => {
      socket.once("data", () => {
        socket.write("S");
        const secure = new tls.TLSSocket(socket, { isServer: true, ...serverCert });
        secure.on("secure", () => {
          accepted.push("handshake");
          secure.destroy();
        });
        secure.on("error", () => undefined);
      });
      socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  async function connect(query: string): Promise<string> {
    const url = `postgres://flagstage:pw@localhost:${port}/flagstage?${query}`;
    const client = new pg.Client(pgConnectionConfig(url, {}));
    client.on("error", () => undefined);
    try {
      await client.connect();
      return "connected";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      client.end().catch(() => undefined);
    }
  }

  it("completes the handshake when the server certificate chains to the root certificate", async () => {
    accepted.length = 0;
    await connect(`sslmode=verify-full&sslrootcert=${caPath}`);
    expect(accepted).toEqual(["handshake"]);
  });

  it("refuses a server whose certificate does not chain to the root certificate", async () => {
    accepted.length = 0;
    const message = await connect(`sslmode=verify-full&sslrootcert=${otherCaPath}`);
    expect(message).toMatch(/self-signed|unable to verify|certificate/i);
    expect(accepted).toEqual([]);
  });

  it("refuses a self-signed server under sslmode=require without a root certificate", async () => {
    accepted.length = 0;
    const message = await connect("sslmode=require");
    expect(message).toMatch(/self-signed|unable to verify|certificate/i);
    expect(accepted).toEqual([]);
  });
});
