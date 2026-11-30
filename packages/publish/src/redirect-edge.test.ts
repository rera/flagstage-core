import { describe, expect, it } from "vitest";

import { loadConfig } from "@flagstage/config";

import { redirectEdge } from "./redirects";

const env = {
  DATABASE_URL: "postgres://flagstage:flagstage@localhost:5432/flagstage",
  BETTER_AUTH_SECRET: "a-production-secret-that-is-not-a-placeholder-0123",
  APP_URL: "http://127.0.0.1:3199"
};

describe("redirectEdge.hostFor", () => {
  it("serves a site on the product domain in production", () => {
    const config = {
      ...loadConfig({ ...env, NODE_ENV: "production" }),
      product: { domain: "sites.example.com" }
    } as ReturnType<typeof loadConfig>;
    expect(redirectEdge(config).hostFor("acme")).toBe("acme.sites.example.com");
  });

  it("serves a site on .localhost outside production", () => {
    const config = {
      ...loadConfig({ ...env, NODE_ENV: "development" }),
      product: { domain: "sites.example.com" }
    } as ReturnType<typeof loadConfig>;
    expect(redirectEdge(config).hostFor("acme")).toBe("acme.localhost");
  });
});
