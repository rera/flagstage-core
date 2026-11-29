import { describe, expect, it } from "vitest";

import { PLUGINS_PATH, emptyAssetMap } from "@flagstage/plugins";

import { IMPORT_HTML_STEPS, runHtmlSteps } from "./html-steps";
import type { CapturedFile, ImportResult } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();

const file = (path: string, text: string): CapturedFile => ({
  path,
  body: enc.encode(text),
  contentType: "text/html"
});

function run(html: string, embeds: object | null = { enabled: true }) {
  const pages = [
    file("watch/index.html", `<!doctype html><html><body><main>${html}</main></body></html>`),
    ...(embeds ? [file(PLUGINS_PATH, JSON.stringify({ version: 1, plugins: { embeds } }))] : [])
  ];
  const result: ImportResult = {
    pages,
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
  const out = runHtmlSteps(
    result,
    { sourceUrl: "https://old.example", assets: emptyAssetMap(), canMakeVariants: false },
    IMPORT_HTML_STEPS
  );
  return dec.decode(out.pages.find((item) => item.path === "watch/index.html")?.body);
}

const YOUTUBE =
  '<iframe width="560" src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="Venue tour" allowfullscreen></iframe>';

describe("the embed step", () => {
  it("converts the iframes of every service core knows, and leaves other iframes alone", () => {
    const out = run(
      `${YOUTUBE}<iframe src="https://player.vimeo.com/video/123456789"></iframe>` +
        '<iframe src="https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC?utm_source=generator"></iframe>' +
        '<iframe src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Facme-radio%2Fmorning-set"></iframe>' +
        '<iframe src="https://www.dailymotion.com/embed/video/x8abc12"></iframe>' +
        '<iframe src="https://www.loom.com/embed/0a1b2c3d4e5f60718293a4b5c6d7e8f9"></iframe>' +
        '<iframe src="https://maps.example.com/embed/xyz"></iframe>'
    );
    expect(out).toContain(
      '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Venue tour" -->'
    );
    for (const url of [
      "https://vimeo.com/123456789",
      "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
      "https://soundcloud.com/acme-radio/morning-set",
      "https://www.dailymotion.com/video/x8abc12",
      "https://www.loom.com/share/0a1b2c3d4e5f60718293a4b5c6d7e8f9"
    ]) {
      expect(out).toContain(`<!--#embed url="${url}" -->`);
    }
    expect(out.match(/<iframe/g)).toHaveLength(1);
    expect(out).toContain("maps.example.com");
  });

  it("does nothing until the site's Embeds plugin is on", () => {
    expect(run(YOUTUBE, null)).toContain("<iframe");
    expect(run(YOUTUBE, { enabled: false })).toContain("<iframe");
    expect(run(YOUTUBE, {})).toContain("<iframe");
  });

  it("leaves a service the site's settings do not allow, and is idempotent", () => {
    expect(run(YOUTUBE, { enabled: true, settings: { providers: ["vimeo"] } })).toContain(
      "<iframe"
    );
    const once = run(YOUTUBE);
    expect(once).not.toContain("<iframe");
    const inner = (html: string) => /<main>([\s\S]*)<\/main>/.exec(html)?.[1] ?? "";
    expect(inner(run(inner(once)))).toBe(inner(once));
  });
});
