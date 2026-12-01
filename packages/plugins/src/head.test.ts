import { describe, expect, it } from "vitest";

import {
  findHead,
  findHeadOrBodyEnd,
  findLastEndTag,
  headReadEnd,
  insertAtBodyStart,
  insertAtHeadStart,
  insertIntoDocument,
  insertIntoHead,
  insertIntoHeadOrCreate
} from "./head";

const TAG = "<!--X-->";
const marked = (html: string): string => insertIntoHead(html, TAG) ?? "no head";

describe("findHead", () => {
  it("ends at the closing tag, in any case and with space before the >", () => {
    const html = "<html><head><title>t</title></head><body></body></html>";
    expect(findHead(html)).toEqual({ end: html.indexOf("</head>"), after: html.indexOf("<body>") });
    expect(marked("<HTML><HEAD><TITLE>t</TITLE></HEAD><BODY></BODY></HTML>")).toBe(
      `<HTML><HEAD><TITLE>t</TITLE>${TAG}\n</HEAD><BODY></BODY></HTML>`
    );
    expect(marked("<head></Head \n><body></body>")).toBe(`<head>${TAG}\n</Head \n><body></body>`);
  });

  it("is not fooled by a </head> in a comment", () => {
    expect(marked("<head><!-- the </head> is below --><title>t</title></head><body></body>")).toBe(
      `<head><!-- the </head> is below --><title>t</title>${TAG}\n</head><body></body>`
    );
    expect(marked("<head><!-- </HEAD> --></head>")).toBe(`<head><!-- </HEAD> -->${TAG}\n</head>`);
    expect(marked("<head><!----></head>")).toBe(`<head><!---->${TAG}\n</head>`);
    expect(marked("<head><!--></head>")).toBe(`<head><!-->${TAG}\n</head>`);
    expect(marked("<head><!---></head>")).toBe(`<head><!--->${TAG}\n</head>`);
    expect(marked("<head><!-- a --!> </head> --></head>")).toBe(
      `<head><!-- a --!> ${TAG}\n</head> --></head>`
    );
    expect(marked('<head><?php echo "a" ?></head>')).toBe(`<head><?php echo "a" ?>${TAG}\n</head>`);
    expect(marked("<head><!x </head></head>")).toBe(`<head><!x </head>${TAG}\n</head>`);
  });

  it("is not fooled by a </head> in a script, style, or other text element", () => {
    const script = '<script>document.write("</head>");</script>';
    expect(marked(`<head>${script}<title>t</title></head><body></body>`)).toBe(
      `<head>${script}<title>t</title>${TAG}\n</head><body></body>`
    );
    expect(marked("<head><SCRIPT>var a = '</head>';</SCRIPT></head>")).toBe(
      `<head><SCRIPT>var a = '</head>';</SCRIPT>${TAG}\n</head>`
    );
    expect(marked("<head><style>/* </head> */</style></head>")).toBe(
      `<head><style>/* </head> */</style>${TAG}\n</head>`
    );
    expect(marked("<head><title>a </head> b</title></head>")).toBe(
      `<head><title>a </head> b</title>${TAG}\n</head>`
    );
    expect(marked("<head><noscript><p>x</head></noscript></head>")).toBe(
      `<head><noscript><p>x</head></noscript>${TAG}\n</head>`
    );
  });

  it("keeps a script going through an escaped </script>, as a browser does", () => {
    const script = "<script><!-- var a = '<script>'; var b = '</script>'; --></script>";
    expect(marked(`<head>${script}</head>`)).toBe(`<head>${script}${TAG}\n</head>`);
    expect(marked("<head><script><!--></script></head>")).toBe(
      `<head><script><!--></script>${TAG}\n</head>`
    );
  });

  it("lets a <!--> end the double-escaped state, which clears both script flags", () => {
    expect(marked("<head><script><!--<script><!--></script></head><body></body>")).toBe(
      `<head><script><!--<script><!--></script>${TAG}\n</head><body></body>`
    );
    expect(marked("<head><script><!--<script><!---></script></head>")).toBe(
      `<head><script><!--<script><!---></script>${TAG}\n</head>`
    );
    expect(marked("<head><script><!--<script>--></script></head>")).toBe(
      `<head><script><!--<script>--></script>${TAG}\n</head>`
    );
  });

  it("is not fooled by a </head> in an attribute value or a template", () => {
    expect(
      marked("<head><meta name=\"a\" content=\"</head>\"><meta name='b' content='>'></head>")
    ).toBe(`<head><meta name="a" content="</head>"><meta name='b' content='>'>${TAG}\n</head>`);
    expect(marked("<head><template><div></head></div></template></head>")).toBe(
      `<head><template><div></head></div></template>${TAG}\n</head>`
    );
    expect(marked("<head><template><template></head></template></head></template></head>")).toBe(
      `<head><template><template></head></template></head></template>${TAG}\n</head>`
    );
  });

  it("treats a quote that does not start an attribute value as plain text", () => {
    expect(marked("<head><link rel=stylesheet href=it's.css></head><body></body>")).toBe(
      `<head><link rel=stylesheet href=it's.css>${TAG}\n</head><body></body>`
    );
  });

  it("ends an unclosed head where the body starts", () => {
    expect(marked("<html><head><title>t</title><body><p>x</p></body></html>")).toBe(
      `<html><head><title>t</title>${TAG}\n<body><p>x</p></body></html>`
    );
    expect(marked("<head><meta charset=utf-8><div>x</div>")).toBe(
      `<head><meta charset=utf-8>${TAG}\n<div>x</div>`
    );
    expect(marked("<head><title>t</title>\n  words")).toBe(
      `<head><title>t</title>${TAG}\n\n  words`
    );
    expect(marked("<head><title>t</title></html>")).toBe(`<head><title>t</title>${TAG}\n</html>`);
    expect(marked("<head><title>t</title>")).toBe(`<head><title>t</title>${TAG}\n`);
    expect(marked("<head><header>x</header>")).toBe(`<head>${TAG}\n<header>x</header>`);
  });

  it("does not count a </head> after the body has started", () => {
    expect(findHead("<html><body><p>x</p></head></body></html>")).toBeNull();
    expect(findHead("<p>x</p></head>")).toBeNull();
    expect(findHead("text <head></head>")).toBeNull();
  });

  it("finds no head in a page or fragment that has none", () => {
    expect(findHead("")).toBeNull();
    expect(findHead("<html><body></body></html>")).toBeNull();
    expect(findHead("<p>hello</p>")).toBeNull();
    expect(findHead("<!-- <head></head> --><body></body>")).toBeNull();
    expect(findHead("<script>var a = '<head></head>';</script><body></body>")).toBeNull();
    expect(findHead("<head")).toBeNull();
    expect(findHead('<head attr="</head>')).toBeNull();
    expect(findHead("site-verification: verify0123.html")).toBeNull();
  });

  it("gives where the head's own end tag ends, for what comes after it", () => {
    const html = "<head><!-- </head> --></head >\n<body></body>";
    const span = findHead(html);
    expect(html.slice(span?.after)).toBe("\n<body></body>");
  });

  it("never throws on a page that stops mid-tag or mid-comment", () => {
    for (const html of ["<head><!-- ", "<head><script>", "<head><meta a='", "<head></", "<"]) {
      expect(() => findHead(html)).not.toThrow();
    }
  });
});

describe("findLastEndTag", () => {
  it("finds the last real end tag, in any case", () => {
    const html = "<body><!-- </body> --><script>'</body>'</script><p>x</p></BODY></html>";
    expect(findLastEndTag(html, "body")).toBe(html.indexOf("</BODY>"));
    expect(findLastEndTag("<body><!-- </body> --></html>", "body")).toBeNull();
    expect(findLastEndTag("<main>a</main><main>b</main>", "main")).toBe(21);
  });
});

describe("insertIntoDocument", () => {
  it("puts a tag at the end of the head, past a comment or script with a </head> in it", () => {
    const html =
      "<html><head><!-- </head> --><script>var h = '</head>';</script></head><body></body></html>";
    expect(insertIntoDocument(html, "<b>")).toBe(
      "<html><head><!-- </head> --><script>var h = '</head>';</script><b>\n</head><body></body></html>"
    );
  });

  it("falls back to the end of the body, ignoring a </body> in a comment or script", () => {
    expect(insertIntoDocument("<body><!-- </body> -->x</body>", "<b>")).toBe(
      "<body><!-- </body> -->x<b>\n</body>"
    );
    expect(insertIntoDocument("<body><script>'</body>'</script>x</BODY>", "<b>")).toBe(
      "<body><script>'</body>'</script>x<b>\n</BODY>"
    );
  });

  it("falls back to the end of the page when there is no head or body end", () => {
    expect(insertIntoDocument("<p>x</p>", "<b>")).toBe("<p>x</p>\n<b>");
    expect(insertIntoDocument("<p><!-- </head></body> --></p>", "<b>")).toBe(
      "<p><!-- </head></body> --></p>\n<b>"
    );
    expect(findHeadOrBodyEnd("<p>x</p>")).toBeNull();
  });
});

describe("insertIntoHeadOrCreate", () => {
  it("uses the head the page has", () => {
    expect(insertIntoHeadOrCreate("<head><!-- </head> --></head>", "<b>")).toBe(
      "<head><!-- </head> --><b>\n</head>"
    );
  });

  it("makes a head after <html>, else after the doctype, else first, when the page has none", () => {
    expect(insertIntoHeadOrCreate("<!doctype html><html lang=en><body></body></html>", "<b>")).toBe(
      "<!doctype html><html lang=en>\n<head>\n<b>\n</head>\n<body></body></html>"
    );
    expect(insertIntoHeadOrCreate("<!DOCTYPE html>\n<main></main>", "<b>")).toBe(
      "<!DOCTYPE html>\n\n<head>\n<b>\n</head>\n<main></main>"
    );
    expect(insertIntoHeadOrCreate("<main></main>", "<b>")).toBe(
      "\n<head>\n<b>\n</head>\n<main></main>"
    );
  });

  it("keeps a comment ahead of the doctype first, so the page stays out of quirks mode", () => {
    expect(
      insertIntoHeadOrCreate("<!-- built by a tool -->\n<!doctype html><main></main>", "<b>")
    ).toBe("<!-- built by a tool -->\n<!doctype html>\n<head>\n<b>\n</head>\n<main></main>");
    expect(insertIntoHeadOrCreate("<!doctype html>", "<b>")).toBe(
      "<!doctype html>\n<head>\n<b>\n</head>\n"
    );
  });

  it("makes no head after an include, which may supply the doctype, <html>, and <head>", () => {
    for (const html of [
      '<!--#include virtual="/_inc/top.html" --><main></main>',
      '<!--#include virtual="/_inc/top.html" --><!doctype html><p>x</p>',
      '<!--#INCLUDE virtual="/_inc/top.html" -->\n<html><body></body></html>',
      "<!-- note --><!--#include virtual='/_inc/top.html' --><!doctype html><main></main>"
    ]) {
      expect(insertIntoHeadOrCreate(html, "<b>")).toBe(html);
    }
  });

  it("still makes a head when the include comes after where the head would go", () => {
    expect(
      insertIntoHeadOrCreate('<main><!--#include virtual="/_inc/nav.html" --></main>', "<b>")
    ).toBe('\n<head>\n<b>\n</head>\n<main><!--#include virtual="/_inc/nav.html" --></main>');
  });
});

describe("headReadEnd", () => {
  it("is where the head ends when the head has its own closing tag", () => {
    const html = "<head><title>t</title></head><body></body>";
    expect(headReadEnd(html)).toBe(html.indexOf("</head>"));
    expect(headReadEnd("<head><!-- </head> --></head>")).toBe(22);
  });

  it("reaches the author's </head> when a stray element closed the head early", () => {
    const html =
      '<head><meta charset="utf-8"><div id="fb-root"></div><title>T</title></head><body>';
    expect(findHead(html)?.end).toBe(html.indexOf("<div"));
    expect(headReadEnd(html)).toBe(html.indexOf("</head>"));
    const fake =
      "<head><div></div><!-- </head> --><script>'</head>'</script><title>T</title></head>";
    expect(headReadEnd(fake)).toBe(fake.lastIndexOf("</head>"));
  });

  it("stays at the implicit end when no </head> follows, and is null with no head", () => {
    const html = "<head><meta charset=utf-8><div>x</div></body>";
    expect(headReadEnd(html)).toBe(html.indexOf("<div>"));
    expect(headReadEnd("<head><title>t</title>")).toBe("<head><title>t</title>".length);
    expect(headReadEnd("<p>x</p>")).toBeNull();
  });
});

describe("headReadEnd, for a head that is never closed", () => {
  it("is the implicit end, whatever a comment or script past it says", () => {
    const html = `<head><meta charset=utf-8><div>x</div><!-- </head> --><script>'</head>'</script><p>y</p>`;
    expect(headReadEnd(html)).toBe(html.indexOf("<div>"));
  });
});

describe("insertAtHeadStart", () => {
  it("goes right after the real <head> tag, past attributes, in any case", () => {
    expect(insertAtHeadStart("<html><head><title>t</title></head><body></body></html>", TAG)).toBe(
      `<html><head>${TAG}\n<title>t</title></head><body></body></html>`
    );
    expect(insertAtHeadStart('<HEAD lang="en" data-x=">"><meta></HEAD>', TAG)).toBe(
      `<HEAD lang="en" data-x=">">${TAG}\n<meta></HEAD>`
    );
  });

  it("is not fooled by a <head> in a comment or script", () => {
    const html = "<!-- <head> --><head><script>var h = '<head>';</script></head>";
    expect(insertAtHeadStart(html, TAG)).toBe(
      `<!-- <head> --><head>${TAG}\n<script>var h = '<head>';</script></head>`
    );
  });

  it("is null when the page has no head tag", () => {
    expect(insertAtHeadStart("<html><body><p>x</p></body></html>", TAG)).toBeNull();
    expect(insertAtHeadStart("<title>t</title><p>x</p>", TAG)).toBeNull();
    expect(insertAtHeadStart("<p>x</p><head></head>", TAG)).toBeNull();
  });
});

describe("insertAtBodyStart", () => {
  it("goes right after the <body> tag, whatever its attributes or a comment hold", () => {
    expect(
      insertAtBodyStart('<html><head></head><body class="a>b"><p>x</p></body></html>', TAG)
    ).toBe(`<html><head></head><body class="a>b">${TAG}\n<p>x</p></body></html>`);
    expect(insertAtBodyStart("<head></head><!-- <body> --><BODY><p>x</p></BODY>", TAG)).toBe(
      `<head></head><!-- <body> --><BODY>${TAG}\n<p>x</p></BODY>`
    );
  });

  it("is where the body begins when the page has no <body> tag", () => {
    expect(insertAtBodyStart("<html><head></head><p>x</p></html>", TAG)).toBe(
      `<html><head></head>${TAG}\n<p>x</p></html>`
    );
    expect(insertAtBodyStart("<head><title>t</title><p>x</p>", TAG)).toBe(
      `<head><title>t</title>${TAG}\n<p>x</p>`
    );
  });

  it("is null for a fragment with no head or body", () => {
    expect(insertAtBodyStart("<p>x</p>", TAG)).toBeNull();
  });
});
