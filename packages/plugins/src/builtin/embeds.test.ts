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

  it("puts the player on the page when the facade is off, using the privacy address by default", () => {
    const { out, files } = build(
      { facade: false },
      page('<!--#embed provider="youtube" id="dQw4w9WgXcQ" -->')
    );
    expect(out).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(out).toContain('loading="lazy"');
    expect([...files.keys()].some((path) => path.startsWith("_flagstage/m/embeds"))).toBe(false);
  });

  it("uses youtube.com when privacy is off, and the Vimeo player address", () => {
    expect(
      build(
        { facade: false, privacy: false },
        page('<!--#embed provider="youtube" id="abcdefghijk" -->')
      ).out
    ).toContain("https://www.youtube.com/embed/abcdefghijk");
    expect(
      build({ facade: false }, page('<!--#embed provider="vimeo" id="123456789" -->')).out
    ).toContain("https://player.vimeo.com/video/123456789");
  });

  it("escapes the title, and drops a bad id, an unknown provider, or one the site did not allow", () => {
    const settings = { providers: ["youtube"] };
    const parse = getPlugin("embeds")!.settings.parse(settings) as never;
    expect(renderEmbed('provider="youtube" id="abcdefghijk" title=\'a "b" <c>\'', parse)).toContain(
      "a &quot;b&quot; &lt;c&gt;"
    );
    expect(renderEmbed('provider="youtube" id="../x"', parse)).toBe("");
    expect(renderEmbed('provider="vimeo" id="123456"', parse)).toBe("");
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
