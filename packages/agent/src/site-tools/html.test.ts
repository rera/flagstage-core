import { describe, expect, it } from "vitest";

import { retagMarkup } from "./html";

const TAG = '<meta property="article:tag" content="harbor">';

describe("retagMarkup, adding a tag to a page with no tag yet", () => {
  it("puts the tag at the head's real end, past a </head> in a comment or script", () => {
    expect(retagMarkup("<head><!-- </head> --></head><body></body>", "harbor")).toContain(
      `<head><!-- </head> -->${TAG}\n</head>`
    );
    const script = "<script>var h = '</head>';</script>";
    expect(retagMarkup(`<head>${script}</head><body></body>`, "harbor")).toContain(
      `<head>${script}${TAG}\n</head>`
    );
  });

  it("finds an upper-case head", () => {
    expect(retagMarkup("<HEAD><TITLE>t</TITLE></HEAD><BODY></BODY>", "harbor")).toContain(
      `<TITLE>t</TITLE>${TAG}\n</HEAD>`
    );
  });

  it("puts the tag first when the page has no head, whatever a comment says", () => {
    const out = retagMarkup("<p>x</p><!-- <head></head> -->", "harbor");
    expect(out.startsWith(`${TAG}\n<p>x</p>`)).toBe(true);
    expect(out.match(/article:tag/g)).toHaveLength(1);
  });
});
