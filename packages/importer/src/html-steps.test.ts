import { describe, expect, it } from "vitest";

import { PLUGINS_PATH, emptyAssetMap, variantsIn, type AssetMap } from "@flagstage/plugins";

import { IMPORT_HTML_STEPS, runHtmlSteps, type HtmlStep } from "./html-steps";
import { imageStep } from "./image-step";
import type { CapturedFile, ImportResult } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();

const page = (body: string) =>
  `<!doctype html><html><head><title>t</title></head><body><main>${body}</main></body></html>`;

function file(path: string, text: string, contentType = "text/html"): CapturedFile {
  return { path, body: enc.encode(text), contentType };
}

function result(pages: CapturedFile[]): ImportResult {
  return {
    pages,
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
}

const assets: AssetMap = {
  ...emptyAssetMap(),
  urls: { "https://old.example/a.jpg": "/photos/a.jpg" },
  files: {
    "/photos/a.jpg": {
      sha256: "a".repeat(64),
      bytes: 100,
      contentType: "image/jpeg",
      width: 1000,
      height: 600
    },
    "/photos/b.png": {
      sha256: "b".repeat(64),
      bytes: 100,
      contentType: "image/png",
      width: 600,
      height: 600
    }
  }
};

const context = { sourceUrl: "https://old.example", assets, canMakeVariants: true };

const textOf = (out: ImportResult, path: string) =>
  dec.decode(out.pages.find((item) => item.path === path)?.body ?? new Uint8Array());

describe("import HTML steps", () => {
  it("runs each step over every HTML page, in order, and leaves other files alone", () => {
    const calls: string[] = [];
    const first: HtmlStep = {
      id: "first",
      rewrite(html, current) {
        calls.push(`first ${current.path} ${current.url}`);
        return `${html}<!--first-->`;
      }
    };
    const second: HtmlStep = {
      id: "second",
      rewrite(html, current, ctx) {
        calls.push(`second ${current.path} ${ctx.sourceUrl}`);
        return html.replace("<!--first-->", "<!--first--><!--second-->");
      }
    };
    const feed = file("feed.xml", "<rss/>", "application/xml");
    const stored = file(".flagstage/notes.html", "<p>x</p>");
    const out = runHtmlSteps(
      result([file("index.html", "<p>a</p>"), file("news/index.html", "<p>b</p>"), feed, stored]),
      context,
      [first, second]
    );
    expect(textOf(out, "index.html")).toBe("<p>a</p><!--first--><!--second-->");
    expect(textOf(out, "news/index.html")).toBe("<p>b</p><!--first--><!--second-->");
    expect(out.pages.find((item) => item.path === "feed.xml")).toBe(feed);
    expect(out.pages.find((item) => item.path === ".flagstage/notes.html")).toBe(stored);
    expect(calls).toEqual([
      "first index.html /",
      "second index.html https://old.example",
      "first news/index.html /news/",
      "second news/index.html https://old.example"
    ]);
  });

  it("hands each step the plugin config the import wrote", () => {
    let seen: string | null = "unset";
    const probe: HtmlStep = {
      id: "probe",
      rewrite(html, _page, ctx) {
        seen = ctx.pluginsText;
        return html;
      }
    };
    runHtmlSteps(
      result([
        file("index.html", "<p>a</p>"),
        file(PLUGINS_PATH, '{"version":1}', "application/json")
      ]),
      context,
      [probe]
    );
    expect(seen).toBe('{"version":1}');
  });

  it("returns the same objects when nothing changed", () => {
    const original = result([file("index.html", "<p>no images</p>")]);
    const out = runHtmlSteps(original, context, IMPORT_HTML_STEPS);
    expect(out.pages[0]).toBe(original.pages[0]);
  });

  it("runs the image step first, and includes the embed step", () => {
    const ids = IMPORT_HTML_STEPS.map((step) => step.id);
    expect(ids[0]).toBe("images");
    expect(ids).toContain("embeds");
  });
});

describe("the image step", () => {
  const run = (html: string, config: object | null = null, canMakeVariants = true) =>
    textOf(
      runHtmlSteps(
        result([
          file("news/index.html", page(html)),
          ...(config
            ? [
                file(
                  PLUGINS_PATH,
                  JSON.stringify({ version: 1, plugins: config }),
                  "application/json"
                )
              ]
            : [])
        ]),
        { ...context, canMakeVariants },
        [imageStep]
      ),
      "news/index.html"
    );

  it("turns a plain img with a stored file into sized, modern, lazy markup", () => {
    const out = run(
      '<img src="/photos/a.jpg" alt="Alpha"><img src="https://old.example/a.jpg" alt="B">'
    );
    expect(out).toContain('<picture><source type="image/avif" srcset="');
    expect(out.match(/<picture>/g)).toHaveLength(2);
    expect(out).toContain('width="1000" height="600"');
    expect(out).toContain('alt="Alpha"');
    expect(out.match(/loading="lazy"/g)).toHaveLength(1);
    expect(variantsIn(out).size).toBe(8);
  });

  it("adds dimensions and loading but names no file when sizes cannot be made", () => {
    const out = run(
      '<img src="/photos/a.jpg" alt=""><img src="/photos/b.png" alt="">',
      null,
      false
    );
    expect(out).not.toContain("<picture>");
    expect(out).toContain('width="600" height="600" loading="lazy"');
  });

  it("keeps existing responsive markup and adds counterparts for stored sources", () => {
    const existing =
      '<img src="/photos/a.jpg" srcset="/photos/a.jpg 1000w, /photos/b.png 600w" sizes="100vw" alt="" loading="lazy">';
    const out = run(existing);
    expect(out).toContain(
      '<img src="/photos/a.jpg" srcset="/photos/a.jpg 1000w, /photos/b.png 600w" sizes="100vw" alt="" loading="lazy"'
    );
    expect(out).toContain('<source type="image/webp"');
  });

  it("uses the breakpoints and quality in the site's plugin config", () => {
    const out = run('<img src="/photos/a.jpg" alt="">', {
      images: { settings: { widths: [300], quality: 50, formats: ["webp"] } }
    });
    expect(out).toContain("-300-q50.webp 300w");
    expect(out).not.toContain("avif");
  });

  it("does nothing when the site turned images off, or when its settings are not valid", () => {
    const html = '<img src="/photos/a.jpg" alt="">';
    expect(run(html, { images: { enabled: false } })).toBe(page(html));
    expect(run(html, { images: { settings: { quality: 900 } } })).toBe(page(html));
  });

  it("leaves a page with no images, and an image it knows nothing about, as it is", () => {
    expect(run("<p>none</p>")).toBe(page("<p>none</p>"));
    const unknown = '<img src="/elsewhere/x.jpg" alt="">';
    expect(run(unknown)).toBe(page(unknown));
  });

  it("gives a second pass nothing to change", () => {
    const once = run('<img src="/photos/a.jpg" alt=""><img src="/photos/b.png" alt="">');
    const again = textOf(
      runHtmlSteps(result([file("news/index.html", once)]), context, [imageStep]),
      "news/index.html"
    );
    expect(again).toBe(once);
  });
});
