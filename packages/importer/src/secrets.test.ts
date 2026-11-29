import { describe, expect, it } from "vitest";

import { isSealed, openSecret, sealSecret } from "./secrets";

const key = "a-server-secret-of-at-least-32-characters";

describe("sealed secrets", () => {
  it("round-trips and does not show the secret", () => {
    const sealed = sealSecret("cfpat-token-value", key);
    expect(isSealed(sealed)).toBe(true);
    expect(sealed).not.toContain("cfpat-token-value");
    expect(openSecret(sealed, key)).toBe("cfpat-token-value");
  });

  it("seals the same value differently each time", () => {
    expect(sealSecret("x-secret-value", key)).not.toBe(sealSecret("x-secret-value", key));
  });

  it("does not open with another key or after a change", () => {
    const sealed = sealSecret("token-value-123", key);
    expect(() => openSecret(sealed, "another-server-secret-that-is-long-enough")).toThrow(
      /could not be opened/
    );
    const parts = sealed.split(".");
    parts[3] = `${parts[3]?.slice(0, -2) ?? ""}AA`;
    expect(() => openSecret(parts.join("."), key)).toThrow(/could not be opened/);
    expect(() => openSecret("plain", key)).toThrow(/not readable/);
  });

  it("refuses a weak server key and treats other values as not sealed", () => {
    expect(() => sealSecret("x", "short")).toThrow(/too short/);
    expect(isSealed("plain-token")).toBe(false);
    expect(isSealed(42)).toBe(false);
  });
});
