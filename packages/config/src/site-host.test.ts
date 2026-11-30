import { describe, expect, it } from "vitest";

import { isLocalHost, siteDefaultHost, siteHostDomain, siteUrl } from "./site-host";

const product = { domain: "sites.example.com" };

describe("siteDefaultHost", () => {
  it("uses the product domain in production", () => {
    expect(siteDefaultHost({ NODE_ENV: "production", product }, "acme")).toBe(
      "acme.sites.example.com"
    );
  });

  it("uses .localhost outside production, whatever domain is configured", () => {
    expect(siteDefaultHost({ NODE_ENV: "development", product }, "acme")).toBe("acme.localhost");
    expect(siteDefaultHost({ NODE_ENV: "test", product }, "acme")).toBe("acme.localhost");
  });

  it("falls back to .localhost when there is no product config", () => {
    expect(siteDefaultHost({ NODE_ENV: "production" }, "acme")).toBe("acme.localhost");
    expect(siteDefaultHost({ NODE_ENV: "development" }, "acme")).toBe("acme.localhost");
  });
});

describe("siteHostDomain", () => {
  it("returns the domain only in production", () => {
    expect(siteHostDomain({ NODE_ENV: "production", product })).toBe("sites.example.com");
    expect(siteHostDomain({ NODE_ENV: "development", product })).toBeUndefined();
  });
});

describe("isLocalHost", () => {
  it.each(["localhost", "acme.localhost", "ACME.LOCALHOST", "127.0.0.1", "[::1]", "intranet"])(
    "treats %s as local",
    (host) => {
      expect(isLocalHost(host)).toBe(true);
    }
  );

  it.each(["acme.sites.example.com", "www.example.org"])("treats %s as a real domain", (host) => {
    expect(isLocalHost(host)).toBe(false);
  });
});

describe("siteUrl", () => {
  it("links a real domain over https", () => {
    expect(siteUrl("acme.sites.example.com")).toBe("https://acme.sites.example.com");
  });

  it("does not link a local name", () => {
    expect(siteUrl("acme.localhost")).toBeUndefined();
    expect(siteUrl("")).toBeUndefined();
  });
});
