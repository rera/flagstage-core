import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { brandBlobKey, loadConfig } from "@flagstage/config";
import { createBlobStore } from "@flagstage/storage";

const saved = vi.hoisted(() => ({
  value: { logoType: null, faviconType: null } as {
    logoType: string | null;
    faviconType: string | null;
  }
}));
vi.mock("./guard", () => ({ database: () => ({}) }));
vi.mock("@flagstage/core", () => ({ getBrandSettings: async () => saved.value }));

import { serveBrandImage } from "./brand-image";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
const deploymentPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 1, 1]);

let dir: string;

function writeConfig(brand: Record<string, unknown>) {
  const file = join(dir, "flagstage.config.json");
  writeFileSync(
    file,
    JSON.stringify({
      domain: "sites.example.com",
      orgName: "Example Organization",
      adminEmail: "admin@example.com",
      bedrockModelId: "amazon.nova-micro-v1:0",
      region: "us-west-2",
      sesFrom: "Acme Sites <noreply@sites.example.com>",
      brand: { name: "Acme Sites", color: "#b4361f", ...brand }
    })
  );
  vi.stubEnv("FLAGSTAGE_CONFIG", file);
}

beforeEach(() => {
  saved.value = { logoType: null, faviconType: null };
  dir = mkdtempSync(join(tmpdir(), "brand-image-"));
  mkdirSync(join(dir, "brand"));
  writeFileSync(join(dir, "brand/logo.png"), deploymentPng);
  vi.stubEnv("DATABASE_URL", "postgres://flagstage:flagstage@localhost:5432/flagstage");
  vi.stubEnv("BETTER_AUTH_SECRET", "local-dev-secret-that-is-long-enough");
  vi.stubEnv("APP_URL", "http://127.0.0.1:3199");
  vi.stubEnv("STORAGE_DRIVER", "fs");
  vi.stubEnv("FS_STORAGE_DIR", join(dir, "storage"));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("serveBrandImage", () => {
  it("serves the deployment logo when nothing is saved", async () => {
    writeConfig({ logo: "brand/logo.png" });
    const response = await serveBrandImage("logo");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(deploymentPng);
  });

  it("serves the saved logo ahead of the deployment logo, with hardening headers", async () => {
    writeConfig({ logo: "brand/logo.png" });
    await createBlobStore(loadConfig()).put(brandBlobKey("logo"), png, "image/png");
    saved.value = { logoType: "image/png", faviconType: null };
    const response = await serveBrandImage("logo");
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
  });

  it("falls back to the deployment image when the saved bytes are missing", async () => {
    writeConfig({ logo: "brand/logo.png" });
    saved.value = { logoType: "image/png", faviconType: null };
    const response = await serveBrandImage("logo");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(deploymentPng);
  });

  it("is not found when neither the platform nor the deployment has the image", async () => {
    writeConfig({ logo: "brand/logo.png" });
    expect((await serveBrandImage("favicon")).status).toBe(404);
    writeConfig({});
    expect((await serveBrandImage("logo")).status).toBe(404);
  });
});
