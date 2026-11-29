import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import { getPlugin } from "../registry";
import "../index";
import { renderEmbed } from "./embeds";

const page = (body: string) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
const build = (settings: Record<string, unknown>, html: string) => {
  const pb = PluginBuild.create({
    configText: JSON.stringify({ version: 1, plugins: { embeds: { enabled: true, settings } } }),
    readFile: () => null
  });
  const out = pb?.page("a.html", html) ?? "";
  return {
    out,
    files: new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]))
  };
};

describe("rendering", () => {
  it("expands a directive into a link that stays in the page, with no request to the video service", () => {
    const { out } = build(
      {},
      page('<!--#embed provider="youtube" id="dQw4w9WgXcQ" title="Course tour" -->')
    );
    expect(out).toContain(
      '<a class="fs-embed-link" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">Watch: Course tour</a>'
    );
    expect(out).toContain('data-provider="youtube"');
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("<!--#embed");
  });

  it("keeps a facade-off player behind consent instead of putting a provider iframe in the page", () => {
    const { out, files } = build(
      { facade: false, consent: "marketing" },
      page('<!--#embed provider="youtube" id="dQw4w9WgXcQ" -->')
    );
    expect(out).not.toContain("<iframe");
    const loader = files.get("_flagstage/islands.js") ?? "";
    expect(loader).toContain('"consent":"marketing"');
    expect(loader).toContain("https://www.youtube-nocookie.com/embed/{id}");
  });

  it("uses youtube.com when privacy is off, and the Vimeo player address", () => {
    const source = (settings: Record<string, unknown>, directive: string) =>
      build(settings, page(directive)).files.get("_flagstage/islands.js") ?? "";
    expect(
      source(
        { facade: false, privacy: false },
        '<!--#embed provider="youtube" id="abcdefghijk" -->'
      )
    ).toContain("https://www.youtube.com/embed/{id}");
    expect(source({ facade: false }, '<!--#embed provider="vimeo" id="123456789" -->')).toContain(
      "https://player.vimeo.com/video/{id}"
    );
  });

  it("escapes the title, drops malformed directives, and keeps a safe link for a provider the site did not allow", () => {
    const settings = { providers: ["youtube"] };
    const parse = getPlugin("embeds")!.settings.parse(settings) as never;
    expect(renderEmbed('provider="youtube" id="abcdefghijk" title=\'a "b" <c>\'', parse)).toContain(
      "a &quot;b&quot; &lt;c&gt;"
    );
    expect(renderEmbed('provider="youtube" id="../x"', parse)).toBe("");
    expect(renderEmbed('provider="vimeo" id="123456"', parse)).toContain(
      'href="https://vimeo.com/123456"'
    );
    expect(renderEmbed('provider="myspace" id="123456"', parse)).toBe("");
  });

  it("writes one play module, gated on the chosen consent category, with player addresses", () => {
    const { files, out } = build(
      { consent: "marketing", providers: ["youtube"] },
      page("<p>x</p>")
    );
    const loader = files.get("_flagstage/islands.js") ?? "";
    expect(loader).toContain('"consent":"marketing"');
    expect(loader).toContain("https://www.youtube-nocookie.com/embed/{id}?autoplay=1");
    expect(loader).not.toContain("vimeo");
    expect(out).toContain("/_flagstage/islands.js");
  });

  it("does not create a player after the visitor revokes consent", () => {
    const { files } = build(
      { consent: "marketing", providers: ["youtube"] },
      page('<!--#embed provider="youtube" id="dQw4w9WgXcQ" -->')
    );
    const source = [...files].find(([path]) => path.startsWith("_flagstage/m/embeds"))?.[1] ?? "";
    let click: (() => void) | undefined;
    const frames: Array<{ src?: string }> = [];
    const link = {
      hidden: false,
      parentNode: { insertBefore: () => undefined }
    };
    const box = {
      textContent: "",
      getAttribute: (name: string) =>
        ({ "data-provider": "youtube", "data-id": "dQw4w9WgXcQ", "data-title": "Tour" })[name],
      setAttribute: () => undefined,
      querySelector: () => link,
      appendChild: (node: { src?: string }) => void frames.push(node)
    };
    const context = vm.createContext({
      document: {
        querySelectorAll: () => [box],
        createElement: (name: string) =>
          name === "button"
            ? {
                addEventListener: (_event: string, handler: () => void) => {
                  click = handler;
                }
              }
            : { setAttribute: () => undefined }
      },
      Array,
      encodeURIComponent
    });
    const run = vm.runInContext(`(${source.replace("export default", "")})`, context) as (
      config: object,
      context: object
    ) => void;
    let granted = true;
    run(
      {
        facade: true,
        consent: "marketing",
        players: {
          youtube: "https://www.youtube-nocookie.com/embed/{id}?autoplay=1"
        }
      },
      { consent: { has: () => granted } }
    );
    granted = false;
    click?.();
    expect(frames).toEqual([]);
  });
});

describe("discovery", () => {
  const found = (html: string) =>
    discoverPlugins({
      importer: "public",
      only: ["embeds"],
      pages: [{ path: "a/index.html", html: page(html) }]
    });

  it("replaces YouTube and Vimeo iframes with directives and records the providers", () => {
    const result = found(
      '<p>Hi</p><iframe width="560" src="https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0" title="Tour" allowfullscreen></iframe><iframe src="https://player.vimeo.com/video/123456789"></iframe>'
    );
    const html = result.replaced.get("a/index.html") ?? "";
    expect(html).toContain('<!--#embed provider="youtube" id="dQw4w9WgXcQ" title="Tour" -->');
    expect(html).toContain('<!--#embed provider="vimeo" id="123456789" -->');
    expect(html).not.toContain("<iframe");
    expect(result.config.plugins.embeds?.settings).toEqual({ providers: ["youtube", "vimeo"] });
  });

  it("handles the privacy address and a self-closed or unclosed-looking iframe, and leaves other iframes alone", () => {
    const result = found(
      '<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk"/><iframe src="https://maps.example.com/embed/xyz"></iframe>'
    );
    const html = result.replaced.get("a/index.html") ?? "";
    expect(html).toContain('id="abcdefghijk"');
    expect(html).toContain("maps.example.com");
    expect(result.config.plugins.embeds?.settings).toEqual({ providers: ["youtube"] });
  });

  it("does not claim lookalike provider hostnames", () => {
    const result = found(
      '<iframe src="https://attacker.youtube.com/embed/dQw4w9WgXcQ"></iframe><iframe src="https://player.vimeo.com.attacker.test/video/123456789"></iframe>'
    );

    expect(result.claims).toEqual([]);
    expect(result.replaced.size).toBe(0);
    expect(result.config.plugins.embeds).toBeUndefined();
  });

  it("claims nothing on a page with no video", () => {
    expect(found("<p>none</p>").claims).toEqual([]);
  });

  it("round trips: what discovery writes, the build turns into a link", () => {
    const result = found(
      '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="Tour"></iframe>'
    );
    const { out } = build({}, result.replaced.get("a/index.html") ?? "");
    expect(out).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
  });
});
