import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

import { webSecrets } from "./web-secrets.mjs";

const prefix = "/flagstage/acme";
const auth = { Name: prefix + "/auth-secret", Value: "test-only" };
const database = {
  Name: prefix + "/database-url",
  Value: "postgres://db.example.org/core?sslrootcert=/app/certs/bundle.pem&connect_timeout=5"
};

it("loads decrypted parameters by name and verifies RDS using the extracted CA", async () => {
  const getParameters = vi.fn().mockResolvedValue({ Parameters: [auth, database] });
  const result = await webSecrets({ getParameters }, prefix);
  expect(getParameters).toHaveBeenCalledWith({
    Names: [database.Name, auth.Name],
    WithDecryption: true
  });
  expect(result.BETTER_AUTH_SECRET).toBe(auth.Value);
  const url = new URL(result.DATABASE_URL);
  expect(url.searchParams.get("sslmode")).toBe("verify-full");
  expect(url.searchParams.get("sslrootcert")).toBe(resolve("certs/rds-global-bundle.pem"));
  expect(url.searchParams.get("connect_timeout")).toBe("5");
});

it.each([auth, database])("rejects a partial parameter response", async (parameter) => {
  const getParameters = vi.fn().mockResolvedValue({ Parameters: [parameter] });
  await expect(webSecrets({ getParameters }, prefix)).rejects.toThrow("Missing web credentials");
});
