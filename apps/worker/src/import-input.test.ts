import { describe, expect, it } from "vitest";

import { importSource } from "./import-input";

describe("importSource", () => {
  it("reads the importer selected by the web process", () => {
    expect(importSource({ IMPORT_SOURCE: "wordpress" })).toBe("wordpress");
    expect(importSource({})).toBeUndefined();
  });
});
