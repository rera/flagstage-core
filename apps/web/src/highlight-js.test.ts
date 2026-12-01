import { describe, expect, it } from "vitest";

import { highlightJs } from "./highlight-js";

const kinds = (code: string) =>
  highlightJs(code)
    .filter((token) => token.kind !== "plain")
    .map((token) => [token.kind, token.text]);

describe("highlightJs", () => {
  it("colors comments, strings, numbers, and keywords", () => {
    expect(kinds('var n = 42; // count\nwindow.x = "a\\"b" + \'c\' + `d`;')).toEqual([
      ["keyword", "var"],
      ["number", "42"],
      ["comment", "// count"],
      ["string", '"a\\"b"'],
      ["string", "'c'"],
      ["string", "`d`"]
    ]);
  });

  it("gives back exactly the code it was given, so the overlay lines up with the text", () => {
    const code = 'if (a) {\n  /* x\n y */ return "z" }\r\n\t0x1F;\n';
    expect(
      highlightJs(code)
        .map((token) => token.text)
        .join("")
    ).toBe(code);
  });

  it("does not color words inside identifiers, or a keyword inside a string or comment", () => {
    expect(kinds("var newest = format1; letter()")).toEqual([["keyword", "var"]]);
    expect(kinds('"if" /* for */')).toEqual([
      ["string", '"if"'],
      ["comment", "/* for */"]
    ]);
  });

  it("colors half-typed code without failing", () => {
    expect(kinds('var s = "open')).toEqual([
      ["keyword", "var"],
      ["string", '"open']
    ]);
    expect(kinds("/* never closed")).toEqual([["comment", "/* never closed"]]);
    expect(highlightJs("")).toEqual([]);
  });
});
