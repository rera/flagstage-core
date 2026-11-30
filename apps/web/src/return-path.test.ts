import { describe, expect, it } from "vitest";

import { safeReturnPath, signInHref } from "./return-path";

describe("safeReturnPath", () => {
  it.each([
    "/invitations/abc123",
    "/a/acme/sites?tab=people",
    "/sites#top",
    "/%2F%2Fevil.example.org"
  ])("keeps the same-origin path %s", (path) => {
    expect(safeReturnPath(path, "/fallback")).toBe(path);
  });

  it.each([
    "https://evil.example.org/",
    "//evil.example.org",
    "/\\evil.example.org",
    "/\t/evil.example.org",
    "/\n/evil.example.org",
    "/invitations/abc\r\nSet-Cookie: a=b",
    "/invitations/abc\u0000",
    "invitations/abc",
    "javascript:alert(1)",
    ""
  ])("rejects %j", (path) => {
    expect(safeReturnPath(path, "/fallback")).toBe("/fallback");
  });

  it("rejects values that are not text", () => {
    expect(safeReturnPath(null, "/fallback")).toBe("/fallback");
    expect(safeReturnPath(undefined, "/fallback")).toBe("/fallback");
  });
});

describe("signInHref", () => {
  it("carries a safe path as the next parameter", () => {
    expect(signInHref("/invitations/a-b_c")).toBe("/sign-in?next=%2Finvitations%2Fa-b_c");
  });

  it("drops an unsafe path", () => {
    expect(signInHref("//evil.example.org")).toBe("/sign-in");
    expect(signInHref()).toBe("/sign-in");
  });
});
