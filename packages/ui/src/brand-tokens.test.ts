import { describe, expect, it } from "vitest";

import { brandTokens, contrastRatio } from "./brand-tokens";

function rgb(value: string | undefined): [number, number, number] {
  const parts = /rgb\((\d+) (\d+) (\d+)\)/.exec(value ?? "");
  if (!parts) throw new Error(`not an rgb value: ${value}`);
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}

describe("brandTokens", () => {
  it("ignores a missing or invalid color", () => {
    expect(brandTokens(undefined)).toBeUndefined();
    expect(brandTokens("teal")).toBeUndefined();
    expect(brandTokens("#12345")).toBeUndefined();
  });

  it.each(["#0f766e", "#c2410c", "#f5c518", "#ffffff", "#000000", "#1f4d3a", "#7c3aed"])(
    "keeps text and fills readable for %s",
    (color) => {
      const tokens = brandTokens(color);
      expect(tokens).toBeDefined();
      const fill = rgb(tokens?.["--primary"]);
      expect(contrastRatio(rgb(tokens?.["--primary-foreground"]), fill)).toBeGreaterThanOrEqual(
        4.5
      );
      const text = rgb(tokens?.["--primary-text"]);
      for (const surface of [
        [255, 255, 255],
        [246, 246, 248]
      ] as const) {
        expect(contrastRatio(text, [...surface])).toBeGreaterThanOrEqual(4.5);
      }
      expect(tokens?.["--ring"]).toBe(tokens?.["--primary-text"]);
    }
  );

  it("leaves a color that already passes unchanged", () => {
    expect(brandTokens("#1f4d3a")?.["--primary-text"]).toBe("rgb(31 77 58)");
  });
});
