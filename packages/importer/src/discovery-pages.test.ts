import { isUtf8 } from "node:buffer";

import { describe, expect, it } from "vitest";

import { discoverPagesFrom } from "./discovery";
import type { CapturedFile } from "./types";

const encoder = new TextEncoder();
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const file = (path: string, body: Uint8Array): CapturedFile => ({
  path,
  body,
  contentType: "text/html"
});

describe("pages handed to discovery", () => {
  it("decodes each page when it is read, and leaves out a page that is not UTF-8", () => {
    const pages = discoverPagesFrom(
      [
        file("index.html", encoder.encode("<p>caf\u00e9 \u2713</p>")),
        file("bad.html", new Uint8Array([0x3c, 0xff, 0xfe])),
        file("_inc/header.html", encoder.encode("<header></header>")),
        file("notes/index.html", encoder.encode("\ufeff<p>with a byte order mark</p>")),
        file("style.css", encoder.encode("body{}"))
      ],
      "https://example.com"
    );
    expect(pages.map((item) => item.path)).toEqual(["index.html", "notes/index.html"]);
    expect(pages[0]?.url).toBe("https://example.com/index.html");
    expect(pages[0]?.html).toBe("<p>caf\u00e9 \u2713</p>");
    expect(pages[1]?.html).toBe("\ufeff<p>with a byte order mark</p>");
    expect(pages.map((item) => item.html)).toEqual([
      "<p>caf\u00e9 \u2713</p>",
      "\ufeff<p>with a byte order mark</p>"
    ]);
    expect(JSON.parse(JSON.stringify(pages[0]))).toMatchObject({ html: "<p>caf\u00e9 \u2713</p>" });
  });

  it("keeps the structured data a page came with", () => {
    const [found] = discoverPagesFrom([
      {
        ...file("a.html", encoder.encode("<p>x</p>")),
        source: { kind: "test.post", data: { id: 1 } }
      }
    ]);
    expect(found?.source).toEqual({ kind: "test.post", data: { id: 1 } });
  });
});

describe("what counts as UTF-8", () => {
  const cases: Array<[string, number[]]> = [
    ["ascii", [0x61, 0x62]],
    ["two byte", [0xc3, 0xa9]],
    ["three byte", [0xe2, 0x9c, 0x93]],
    ["four byte", [0xf0, 0x9f, 0x98, 0x80]],
    ["byte order mark", [0xef, 0xbb, 0xbf, 0x61]],
    ["lone continuation", [0x80]],
    ["truncated", [0xe2, 0x9c]],
    ["overlong", [0xc0, 0x80]],
    ["surrogate", [0xed, 0xa0, 0x80]],
    ["past the last code point", [0xf4, 0x90, 0x80, 0x80]],
    ["invalid lead", [0xff]],
    ["null", [0x00, 0x61]]
  ];

  it.each(cases)("agrees with a strict decoder on %s", (_name, bytes) => {
    const body = new Uint8Array(bytes);
    let decodes = true;
    try {
      strict.decode(body);
    } catch {
      decodes = false;
    }
    expect(isUtf8(body)).toBe(decodes);
  });
});
