import { describe, expect, it } from "vitest";

import { scopeLabel } from "./context-switcher";

describe("scopeLabel", () => {
  it("names the site when one is open", () => {
    expect(scopeLabel({ canRead: false }, { name: "Pier" })).toBe("Pier");
    expect(scopeLabel({ canRead: true }, { name: "Pier" })).toBe("Pier");
  });

  it("offers All sites only to a person who can open that page", () => {
    expect(scopeLabel({ canRead: true }, undefined)).toBe("All sites");
    expect(scopeLabel({ canRead: false }, undefined)).toBe("");
  });

  it("has no line without an account", () => {
    expect(scopeLabel(undefined, undefined)).toBe("");
  });
});
