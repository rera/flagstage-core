import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { liveHost } from "./site-host";

beforeEach(() => {
  const file = join(mkdtempSync(join(tmpdir(), "site-host-")), "flagstage.config.json");
  writeFileSync(
    file,
    JSON.stringify({
      domain: "sites.example.com",
      orgName: "Acme",
      adminEmail: "admin@example.com",
      bedrockModelId: "amazon.nova-micro-v1:0",
      region: "us-west-2",
      sesFrom: "Acme <noreply@sites.example.com>",
      brand: { name: "Acme", color: "#b4361f" }
    })
  );
  vi.stubEnv("FLAGSTAGE_CONFIG", file);
  vi.stubEnv("DATABASE_URL", "postgres://flagstage:flagstage@localhost:5432/flagstage");
  vi.stubEnv("BETTER_AUTH_SECRET", "a-production-secret-that-is-not-a-placeholder-0123");
  vi.stubEnv("APP_URL", "http://127.0.0.1:3199");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("liveHost", () => {
  it("is the site slug under the product domain in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(liveHost("acme")).toBe("acme.sites.example.com");
  });

  it("is the site slug under .localhost in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(liveHost("acme")).toBe("acme.localhost");
  });
});
