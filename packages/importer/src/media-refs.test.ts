import { describe, expect, it } from "vitest";

import { mapMediaRefs, mediaRefsIn } from "./media-refs";

const html = (body: string) => mediaRefsIn(body, "html");

describe("media references in HTML", () => {
  it("reads img src and srcset", () => {
    expect(
      html(
        `<img src="https://a.example/1.png" srcset="https://a.example/2.png 1x, //a.example/3.png 2x">`
      )
    ).toEqual(["https://a.example/1.png", "https://a.example/2.png", "//a.example/3.png"]);
  });

  it("reads picture sources and the img inside", () => {
    expect(
      html(
        `<picture><source type="image/webp" srcset="https://a.example/w.webp 480w, https://a.example/w2.webp 960w"><img src="https://a.example/f.jpg"></picture>`
      )
    ).toEqual(["https://a.example/w.webp", "https://a.example/w2.webp", "https://a.example/f.jpg"]);
  });

  it("reads the lazy-loading attributes", () => {
    expect(
      html(
        `<img data-src="https://a.example/s.png" data-srcset="https://a.example/s1.png 1x, https://a.example/s2.png 2x" data-original="https://a.example/o.png" src="data:image/gif;base64,R0lGOD">`
      )
    ).toEqual([
      "https://a.example/s.png",
      "https://a.example/s1.png",
      "https://a.example/s2.png",
      "https://a.example/o.png",
      "data:image/gif;base64,R0lGOD"
    ]);
  });

  it("reads video poster and the sources of video and audio", () => {
    expect(
      html(
        `<video src="https://a.example/v.mp4" poster="https://a.example/p.jpg"><source src="https://a.example/v.webm" type="video/webm"></video><audio src="https://a.example/s.mp3"></audio>`
      )
    ).toEqual([
      "https://a.example/v.mp4",
      "https://a.example/p.jpg",
      "https://a.example/v.webm",
      "https://a.example/s.mp3"
    ]);
  });

  it("reads share images and icons in the head, whatever the attribute order", () => {
    expect(
      html(
        [
          `<meta content="https://a.example/og.png" property="og:image">`,
          `<meta name="twitter:image" content="https://a.example/tw.png">`,
          `<meta name="description" content="https://a.example/not-media">`,
          `<link href="https://a.example/fav.ico" rel="shortcut icon">`,
          `<link rel="apple-touch-icon" href="https://a.example/touch.png">`,
          `<link rel="stylesheet" href="https://a.example/site.css">`,
          `<link rel="canonical" href="https://a.example/page">`
        ].join("")
      )
    ).toEqual([
      "https://a.example/og.png",
      "https://a.example/tw.png",
      "https://a.example/fav.ico",
      "https://a.example/touch.png"
    ]);
  });

  it("reads url() in style attributes and style blocks", () => {
    expect(
      html(
        `<div style="background:url(&quot;https://a.example/b1.png&quot;) no-repeat"></div><p style='background-image: url( "https://a.example/b2.png" )'></p><style>.x{background:url(https://a.example/b3.png)}@font-face{src:url('https://a.example/f.woff2')}@import url(https://a.example/more.css);</style>`
      )
    ).toEqual([
      "https://a.example/b1.png",
      "https://a.example/b2.png",
      "https://a.example/b3.png",
      "https://a.example/f.woff2"
    ]);
  });

  it("never reads a link, a frame, or a script", () => {
    expect(
      html(
        `<a href="https://a.example/page">x</a><a href="https://a.example/pic.png"><span>pic</span></a><iframe src="https://a.example/embed"></iframe><script src="https://a.example/app.js"></script><form action="https://a.example/post"></form>`
      )
    ).toEqual([]);
  });

  it("does not split an address at a comma", () => {
    expect(
      html(`<img srcset="https://a.example/x,w_200/p.png 1x, data:image/png;base64,AAAA 2x">`)
    ).toEqual(["https://a.example/x,w_200/p.png", "data:image/png;base64,AAAA"]);
  });

  it("decodes entities in the address", () => {
    expect(html(`<img src="https://a.example/p?x=1&amp;y=2">`)).toEqual([
      "https://a.example/p?x=1&y=2"
    ]);
  });

  it("decodes numeric entities, and decodes each entity once", () => {
    expect(
      html(
        `<img src="https://a.example/p?x=1&#38;y=2&#x26;z=3"><img src="https://a.example/q?a=&amp;#38;">`
      )
    ).toEqual(["https://a.example/p?x=1&y=2&z=3", "https://a.example/q?a=&#38;"]);
    expect(html(`<div style="background:url(&#x27;https://a.example/s.png&#x27;)"></div>`)).toEqual(
      ["https://a.example/s.png"]
    );
  });

  it("reads uppercase tags and unquoted values", () => {
    expect(html(`<IMG SRC=https://a.example/u.png ALT=x>`)).toEqual(["https://a.example/u.png"]);
  });
});

describe("media references in CSS", () => {
  it("reads url() with and without quotes, and skips @import", () => {
    expect(
      mediaRefsIn(
        `@import url("https://a.example/x.css");.a{background:url(https://a.example/1.png)}.b{background:url( 'https://a.example/2.png' )}`,
        "css"
      )
    ).toEqual(["https://a.example/1.png", "https://a.example/2.png"]);
  });

  it("does not decode entities in a stylesheet", () => {
    expect(mediaRefsIn(`.a{background:url(https://a.example/p?x=1&amp;y=2)}`, "css")).toEqual([
      "https://a.example/p?x=1&amp;y=2"
    ]);
  });
});

describe("rewriting media references", () => {
  const swap = (raw: string) =>
    raw.startsWith("https://a.example/") ? `/m/${raw.slice(18)}` : null;

  it("rewrites every entry of a srcset and keeps descriptors and spacing", () => {
    expect(
      mapMediaRefs(
        `<img srcset="https://a.example/1.png 1x,  https://a.example/2.png 2x" data-srcset="https://a.example/3.png 480w, https://other.example/4.png 960w" data-src='https://a.example/5.png'>`,
        "html",
        swap
      )
    ).toBe(
      `<img srcset="/m/1.png 1x,  /m/2.png 2x" data-srcset="/m/3.png 480w, https://other.example/4.png 960w" data-src='/m/5.png'>`
    );
  });

  it("rewrites url() inside a style attribute and keeps its quoting", () => {
    expect(
      mapMediaRefs(
        `<div style="background:url(&quot;https://a.example/b.png&quot;)"></div><style>.x{background:url('https://a.example/c.png')}</style>`,
        "html",
        swap
      )
    ).toBe(
      `<div style="background:url(&quot;/m/b.png&quot;)"></div><style>.x{background:url('/m/c.png')}</style>`
    );
  });

  it("rewrites meta, link, poster, and unquoted attributes", () => {
    expect(
      mapMediaRefs(
        `<meta property="og:image" content="https://a.example/og.png"><link rel="icon" href=https://a.example/i.ico><video poster="https://a.example/p.jpg"></video>`,
        "html",
        swap
      )
    ).toBe(
      `<meta property="og:image" content="/m/og.png"><link rel="icon" href=/m/i.ico><video poster="/m/p.jpg"></video>`
    );
  });

  it("leaves text it did not change byte for byte", () => {
    const page = `<!doctype html><p class='x' data-a=1>hi &amp; bye</p><a href="https://a.example/x.png">x</a><img src="https://other.example/y.png"  alt = "y" >`;
    expect(mapMediaRefs(page, "html", swap)).toBe(page);
  });

  it("escapes what it writes into an attribute", () => {
    expect(mapMediaRefs(`<img src="https://a.example/p.png">`, "html", () => `/m/a"b&c`)).toBe(
      `<img src="/m/a&quot;b&amp;c">`
    );
  });
});
