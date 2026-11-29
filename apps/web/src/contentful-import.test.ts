import { describe, expect, it } from "vitest";

import { openSecret } from "@flagstage/importer";

import {
  prepareContentfulImport,
  readContentfulForm,
  type ContentfulForm
} from "./contentful-import";

const secret = "a-server-secret-of-at-least-32-characters";

const form = (extra: Partial<ContentfulForm> = {}): ContentfulForm => ({
  spaceId: "acmespace001",
  environment: "master",
  token: "cfpat-real-looking-token-1234",
  locale: "",
  sampleLimit: "300",
  types: JSON.stringify({
    story: { include: true, urlPattern: "/story/{slug}" },
    tag: { include: false }
  }),
  ...extra
});

describe("Contentful import form", () => {
  it("reads the form fields", () => {
    const data = new FormData();
    data.set("contentfulSpace", " acmespace001 ");
    data.set("contentfulToken", " tok ");
    data.set("contentfulSampleLimit", "5");
    expect(readContentfulForm(data)).toMatchObject({
      spaceId: "acmespace001",
      token: "tok",
      sampleLimit: "5",
      environment: "",
      types: ""
    });
  });

  it("turns the form into settings and seals the token", () => {
    const prepared = prepareContentfulImport(form(), secret);
    if (!prepared.ok) throw new Error(prepared.error);
    expect(prepared.config).toMatchObject({
      spaceId: "acmespace001",
      environment: "master",
      sampleLimit: 300,
      contentTypes: {
        story: { include: true, urlPattern: "/story/{slug}" },
        tag: { include: false }
      }
    });
    expect(JSON.stringify(prepared.config)).not.toContain("cfpat-real");
    const sealed = prepared.secrets.accessToken ?? "";
    expect(sealed).not.toContain("cfpat-real");
    expect(openSecret(sealed, secret)).toBe("cfpat-real-looking-token-1234");
  });

  it("leaves the limit unset when the field is empty", () => {
    const prepared = prepareContentfulImport(form({ sampleLimit: "", types: "" }), secret);
    if (!prepared.ok) throw new Error(prepared.error);
    expect(prepared.config.sampleLimit).toBeUndefined();
    expect(prepared.config.contentTypes).toEqual({});
  });

  it.each([
    [{ token: "" }, /access token/],
    [{ spaceId: "bad id" }, /space ID/],
    [{ sampleLimit: "0" }, /whole number/],
    [{ sampleLimit: "abc" }, /whole number/],
    [{ types: "{not json" }, /could not be read/],
    [{ types: "[]" }, /could not be read/],
    [{ types: JSON.stringify({ story: { urlPattern: "story" } }) }, /Start the URL pattern with/]
  ])("rejects %j", (extra, message) => {
    const prepared = prepareContentfulImport(form(extra), secret);
    expect(prepared.ok).toBe(false);
    if (!prepared.ok) {
      expect(prepared.error).toMatch(message);
      expect(prepared.error).not.toContain("cfpat-real");
    }
  });
});
