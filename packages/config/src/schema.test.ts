import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { renderConfigurationMarkdown } from "./docs";
import { ConfigError, loadConfig } from "./schema";
import { loadFileConfig } from "./file";

const valid = {
  DATABASE_URL: "postgres://flagstage:flagstage@localhost:5432/flagstage",
  BETTER_AUTH_SECRET: "local-dev-secret-that-is-long-enough",
  APP_URL: "http://localhost:3000"
};

describe("loadConfig", () => {
  it("applies defaults for a local install", () => {
    const config = loadConfig(valid);
    expect(config.STORAGE_DRIVER).toBe("fs");
    expect(config.IMPORT_MAX_DEPTH).toBe(6);
    expect(config.IMPORT_MAX_PAGES).toBeUndefined();
    expect(config.IMPORT_MAX_ASSETS).toBeUndefined();
    expect(config.IMPORT_HOST_INTERVAL_MS).toBe(200);
    expect(config.IMPORT_RENDER).toBe("browser");
    expect(config.IMPORT_RENDER_CONCURRENCY).toBe(4);
    expect(config.IMPORT_RENDER_TIMEOUT_MS).toBe(10_000);
    expect(config.IMPORT_RENDER_NO_SANDBOX).toBe(false);
    expect(config.EMAIL_PASSWORD_ENABLED).toBe(true);
    expect(config.ANALYTICS_ENABLED).toBe(true);
    expect(config.AGENT_TIMEOUT_SEC).toBe(600);
  });

  it("reads the import cap and render overrides from the environment", () => {
    const config = loadConfig({
      ...valid,
      IMPORT_MAX_PAGES: "25000",
      IMPORT_MAX_ASSETS: "100000",
      IMPORT_RENDER: "HTTP",
      IMPORT_RENDER_CONCURRENCY: "8",
      IMPORT_RENDER_NO_SANDBOX: "1"
    });
    expect(config.IMPORT_MAX_PAGES).toBe(25_000);
    expect(config.IMPORT_MAX_ASSETS).toBe(100_000);
    expect(config.IMPORT_RENDER).toBe("http");
    expect(config.IMPORT_RENDER_CONCURRENCY).toBe(8);
    expect(config.IMPORT_RENDER_NO_SANDBOX).toBe(true);
    expect(loadConfig({ ...valid, IMPORT_MAX_PAGES: "" }).IMPORT_MAX_PAGES).toBeUndefined();
    expect(loadConfig({ ...valid, IMPORT_RENDER: "" }).IMPORT_RENDER).toBe("browser");
  });

  it("reads the pause between import requests, and refuses one outside 0 to 60000", () => {
    expect(loadConfig({ ...valid, IMPORT_HOST_INTERVAL_MS: "50" }).IMPORT_HOST_INTERVAL_MS).toBe(
      50
    );
    expect(loadConfig({ ...valid, IMPORT_HOST_INTERVAL_MS: "0" }).IMPORT_HOST_INTERVAL_MS).toBe(0);
    expect(loadConfig({ ...valid, IMPORT_HOST_INTERVAL_MS: "" }).IMPORT_HOST_INTERVAL_MS).toBe(200);
    expect(loadConfig({ ...valid, IMPORT_HOST_INTERVAL_MS: "60000" }).IMPORT_HOST_INTERVAL_MS).toBe(
      60_000
    );
    for (const blank of [" ", "\t", "  \n"]) {
      expect(loadConfig({ ...valid, IMPORT_HOST_INTERVAL_MS: blank }).IMPORT_HOST_INTERVAL_MS).toBe(
        200
      );
    }
    for (const bad of ["-1", "1.5", "abc", "60001"]) {
      expect(() => loadConfig({ ...valid, IMPORT_HOST_INTERVAL_MS: bad })).toThrow(
        /IMPORT_HOST_INTERVAL_MS/
      );
    }
  });

  it("refuses import caps outside the platform bounds and an unknown render mode", () => {
    for (const bad of ["0", "-1", "1.5", "abc", "1000001"]) {
      expect(() => loadConfig({ ...valid, IMPORT_MAX_PAGES: bad })).toThrow(/IMPORT_MAX_PAGES/);
    }
    expect(loadConfig({ ...valid, IMPORT_MAX_PAGES: "1000000" }).IMPORT_MAX_PAGES).toBe(1_000_000);
    expect(() => loadConfig({ ...valid, IMPORT_MAX_ASSETS: "10000001" })).toThrow(
      /IMPORT_MAX_ASSETS/
    );
    expect(() => loadConfig({ ...valid, IMPORT_RENDER: "chrome" })).toThrow(/IMPORT_RENDER/);
  });

  it("lists every invalid field in one error", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    try {
      loadConfig({});
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = (error as Error).message;
      expect(message).toContain("DATABASE_URL");
      expect(message).toContain("BETTER_AUTH_SECRET");
      expect(message).toContain("APP_URL");
    }
  });

  it("rejects placeholder secrets in production", () => {
    expect(() =>
      loadConfig({
        ...valid,
        NODE_ENV: "production",
        BETTER_AUTH_SECRET: "replace-me-with-32-chars-minimum-secret"
      })
    ).toThrow(/unique secret/);
  });

  it("requires a bucket when storage is s3", () => {
    expect(() => loadConfig({ ...valid, STORAGE_DRIVER: "s3" })).toThrow(/S3_BUCKET/);
  });

  it("rejects a plugin secrets key that is not exactly 32 bytes of base64", () => {
    const explicit = Buffer.alloc(32, 7).toString("base64");
    expect(loadConfig({ ...valid, PLUGIN_SECRETS_KEY: explicit }).PLUGIN_SECRETS_KEY).toBe(
      explicit
    );
    expect(() => loadConfig({ ...valid, PLUGIN_SECRETS_KEY: "c2hvcnQ=" })).toThrow(
      /PLUGIN_SECRETS_KEY/
    );
    expect(() => loadConfig({ ...valid, PLUGIN_SECRETS_KEY: `${explicit.slice(0, -1)}!` })).toThrow(
      /PLUGIN_SECRETS_KEY/
    );
  });

  it("accepts only HTTP origins in the Algolia endpoint allowlist", () => {
    expect(
      loadConfig({
        ...valid,
        FLAGSTAGE_ALGOLIA_ENDPOINTS: "https://proxy.example, http://127.0.0.1:4010/"
      }).FLAGSTAGE_ALGOLIA_ENDPOINTS
    ).toBe("https://proxy.example, http://127.0.0.1:4010/");
    expect(() =>
      loadConfig({
        ...valid,
        FLAGSTAGE_ALGOLIA_ENDPOINTS: "https://proxy.example/api"
      })
    ).toThrow(/HTTP\(S\) origins/);
  });

  it("does not require a model API key in production", () => {
    const config = loadConfig({ ...valid, NODE_ENV: "production" });
    expect(config.AGENT_MODEL).toBe("amazon.nova-micro-v1:0");
  });

  it("keeps docs/configuration.md in sync with the schema", () => {
    const file = readFileSync(
      resolve(import.meta.dirname, "../../../docs/configuration.md"),
      "utf8"
    );
    expect(file).toBe(renderConfigurationMarkdown());
  });

  it("accepts the repository config file", () => {
    const file = loadFileConfig(resolve(import.meta.dirname, "../../../flagstage.config.json"));
    expect(file.domain).toBe("sites.example.com");
    expect(file.adminEmail).toContain("@");
    expect(file.brand.color).toMatch(/^#[0-9a-fA-F]{6}$/);
  });
});
