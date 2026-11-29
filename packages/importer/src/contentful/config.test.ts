import { describe, expect, it } from "vitest";

import { apiBase, ContentfulConfigError, limitFor, parseContentfulConfig, redact } from "./config";

describe("Contentful settings", () => {
  it("fills defaults", () => {
    const config = parseContentfulConfig({ spaceId: "acmespace001" });
    expect(config).toMatchObject({
      environment: "master",
      region: "us",
      preview: false,
      sampleOrder: "newest",
      templateSamples: 3,
      assets: "rehost",
      mode: "auto",
      pagination: "cursor",
      linkDepth: 2,
      contentTypes: {}
    });
    expect(config.sampleLimit).toBeUndefined();
  });

  it.each([
    [{ spaceId: "" }, /space ID/],
    [{ spaceId: "abc def" }, /space ID/],
    [{ spaceId: "acmespace001", environment: "../x" }, /environment/],
    [{ spaceId: "acmespace001", sampleLimit: 0 }, /sampleLimit/],
    [{ spaceId: "acmespace001", templateSamples: 99 }, /templateSamples/],
    [
      { spaceId: "acmespace001", contentTypes: { story: { urlPattern: "story/{slug}" } } },
      /Start the URL pattern with/
    ],
    ...[
      "/story?slug={slug}",
      "/story/{slug}#top",
      "/story\\{slug}",
      "/../outside/{slug}",
      "/a/./{slug}",
      "/%2e%2e/{slug}"
    ].map((urlPattern): [object, RegExp] => [
      { spaceId: "acmespace001", contentTypes: { story: { urlPattern } } },
      /contentTypes\.story\.urlPattern: A URL pattern is a plain path/
    ])
  ])("rejects %j", (input, message) => {
    expect(() => parseContentfulConfig(input)).toThrow(ContentfulConfigError);
    expect(() => parseContentfulConfig(input)).toThrow(message);
  });

  it("applies a type's own limit before the default, and null before both", () => {
    const config = parseContentfulConfig({
      spaceId: "acmespace001",
      sampleLimit: 300,
      contentTypes: { story: { limit: 50 }, page: { limit: null }, tag: {} }
    });
    expect(limitFor(config, "story")).toBe(50);
    expect(limitFor(config, "page")).toBeNull();
    expect(limitFor(config, "tag")).toBe(300);
    expect(limitFor(config, "unlisted")).toBe(300);
    expect(limitFor(parseContentfulConfig({ spaceId: "acmespace001" }), "story")).toBeNull();
  });

  it("picks the API host from region and preview, and only an operator can override it", () => {
    expect(apiBase({ region: "us", preview: false }, {})).toBe("https://cdn.contentful.com");
    expect(apiBase({ region: "us", preview: true }, {})).toBe("https://preview.contentful.com");
    expect(apiBase({ region: "eu", preview: false }, {})).toBe("https://cdn.eu.contentful.com");
    expect(
      apiBase(
        { region: "us", preview: false },
        { FLAGSTAGE_CONTENTFUL_API_BASE: "http://127.0.0.1:4002/" }
      )
    ).toBe("http://127.0.0.1:4002");
    const config = parseContentfulConfig({
      spaceId: "acmespace001",
      apiBase: "https://evil.example"
    });
    expect(config).not.toHaveProperty("apiBase");
  });

  it("removes tokens from text", () => {
    expect(
      redact("failed with abcdef123456 and access_token=zzzzzzzzzz&x=1", ["abcdef123456"])
    ).toBe("failed with [token] and access_token=[token]&x=1");
    expect(redact("Authorization: Bearer AbCdEf123456_-.", [])).toBe(
      "Authorization: Bearer [token]"
    );
  });
});
