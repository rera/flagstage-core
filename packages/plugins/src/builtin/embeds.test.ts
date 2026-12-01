import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { parsePluginsFile } from "../config";
import { discoverPlugins } from "../discover";
import { convertEmbedIframes, embedSettingsSchema } from "../embeds";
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
  it("expands a directive into a link in a marker that stays in the page, with no request to the service", () => {
    const { out } = build(
      {},
      page('<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Venue tour" -->')
    );
    expect(out).toContain('data-embed="link"');
    expect(out).toContain('data-provider="youtube"');
    expect(out).toContain(
      '<a class="fs-embed-link" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">Venue tour</a>'
    );
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("<!--#embed");
  });

  it("still reads the older provider and id directive", () => {
    const { out } = build(
      {},
      page('<!--#embed provider="youtube" id="dQw4w9WgXcQ" title="Venue tour" -->')
    );
    expect(out).toContain('data-url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    const vimeo = build({}, page('<!--#embed provider="vimeo" id="123456789" -->')).out;
    expect(vimeo).toContain('data-url="https://vimeo.com/123456789"');
    expect(vimeo).toContain(">Vimeo link</a>");
  });

  it("keeps a provider iframe out of the page, and names the consent category in the loader", () => {
    const { out, files } = build(
      { facade: false, consent: "marketing" },
      page('<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" -->')
    );
    expect(out).not.toContain("<iframe");
    const loader = files.get("_flagstage/islands.js") ?? "";
    expect(loader).toContain('"consent":"marketing"');
    expect(loader).toContain('"facade":false');
  });

  it("escapes the title, drops directives with no usable address, and keeps a plain link for a service the site did not allow", () => {
    const settings = getPlugin("embeds")!.settings.parse({ providers: ["youtube"] }) as never;
    expect(
      renderEmbed('url="https://www.youtube.com/watch?v=abcdefghijk" title=\'a "b" <c>\'', settings)
    ).toContain("a &quot;b&quot; &lt;c&gt;");
    expect(renderEmbed('provider="youtube" id="../x"', settings)).toBe("");
    expect(renderEmbed('url="javascript:alert(1)"', settings)).toBe("");
    expect(renderEmbed('url="https://user:pw@www.youtube.com/watch?v=abcdefghijk"', settings)).toBe(
      ""
    );
    expect(renderEmbed('provider="myspace" id="123456"', settings)).toBe("");
    const plain = renderEmbed('url="https://vimeo.com/123456" title="Reel"', settings);
    expect(plain).toBe('<a class="fs-embed-link" href="https://vimeo.com/123456">Reel</a>');
    expect(renderEmbed('url="https://media.example.org/v/9"', settings)).not.toContain(
      "data-embed"
    );
    const open = getPlugin("embeds")!.settings.parse({}) as never;
    expect(renderEmbed('url="https://media.example.org/v/9"', open)).toContain('data-embed="link"');
  });

  it("allows a service by host as well as by id", () => {
    const settings = getPlugin("embeds")!.settings.parse({
      providers: ["media.example.org"]
    }) as never;
    expect(renderEmbed('url="https://www.media.example.org/v/9"', settings)).toContain(
      'data-embed="link"'
    );
    expect(
      renderEmbed('url="https://www.youtube.com/watch?v=abcdefghijk"', settings)
    ).not.toContain("data-embed");
  });

  it("writes one play module, gated on the chosen consent category", () => {
    const { files, out } = build({ consent: "marketing" }, page("<p>x</p>"));
    const loader = files.get("_flagstage/islands.js") ?? "";
    expect(loader).toContain('"consent":"marketing"');
    expect(loader).toContain('"facade":true');
    expect(out).toContain("/_flagstage/islands.js");
  });

  type FakeNode = {
    src?: string;
    hidden?: boolean;
    className?: string;
    children: FakeNode[];
    attrs: Map<string, string>;
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null | undefined;
    appendChild(node: FakeNode): void;
    addEventListener?(event: string, handler: () => void): void;
    querySelector?(selector: string): FakeNode | null;
    parentNode?: { insertBefore(node: FakeNode, before: FakeNode): void };
    textContent?: string;
  };

  function runModule(options: {
    attrs: Record<string, string>;
    config: { facade: boolean; consent: string };
    granted: () => boolean;
  }) {
    const { files } = build({}, page("<p>x</p>"));
    const source = [...files].find(([path]) => path.startsWith("_flagstage/m/embeds"))?.[1] ?? "";
    const clicks: Array<() => void> = [];
    const frames: FakeNode[] = [];
    const inserted: FakeNode[] = [];
    const node = (attrs: Record<string, string> = {}): FakeNode => {
      const map = new Map(Object.entries(attrs));
      return {
        children: [],
        attrs: map,
        setAttribute: (name, value) => void map.set(name, value),
        getAttribute: (name) => map.get(name),
        appendChild(child) {
          this.children.push(child);
        }
      };
    };
    const thumb = node();
    const link = node();
    link.querySelector = (selector) => (selector === "img" ? thumb : null);
    link.parentNode = { insertBefore: (added) => void inserted.push(added) };
    const box = node(options.attrs);
    box.querySelector = () => link;
    box.appendChild = (child) => void frames.push(child);
    const context = vm.createContext({
      document: {
        querySelectorAll: () => [box],
        createElement: (name: string) => {
          const created = node();
          if (name === "button") {
            created.addEventListener = (_event, handler) => void clicks.push(handler);
          }
          return created;
        }
      },
      Array
    });
    const run = vm.runInContext(`(${source.replace("export default", "")})`, context) as (
      config: object,
      context: object
    ) => void;
    run(options.config, { consent: { has: () => options.granted() } });
    return { box, link, frames, inserted, clicks, thumb };
  }

  const facadeAttrs = {
    "data-embed": "facade",
    "data-src": "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "data-autoplay": "autoplay=1",
    "data-title": "Tour"
  };

  it("swaps the player in only when the play button is pressed, with autoplay and a sandbox", () => {
    const { frames, inserted, clicks, link, thumb } = runModule({
      attrs: facadeAttrs,
      config: { facade: true, consent: "marketing" },
      granted: () => true
    });
    expect(frames).toEqual([]);
    expect(link.hidden).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.children[0]).toBe(thumb);
    clicks[0]?.();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1");
    expect(frames[0]?.attrs.get("sandbox")).toContain("allow-scripts");
    expect(frames[0]?.attrs.get("referrerpolicy")).toBe("strict-origin-when-cross-origin");
  });

  it("does not create a player after the visitor revokes consent", () => {
    let granted = true;
    const { frames, clicks } = runModule({
      attrs: facadeAttrs,
      config: { facade: true, consent: "marketing" },
      granted: () => granted
    });
    granted = false;
    clicks[0]?.();
    expect(frames).toEqual([]);
  });

  it("puts the player straight in, without autoplay, when the facade is off, and refuses a non-https address", () => {
    const direct = runModule({
      attrs: facadeAttrs,
      config: { facade: false, consent: "functional" },
      granted: () => true
    });
    expect(direct.frames[0]?.src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    const insecure = runModule({
      attrs: { ...facadeAttrs, "data-src": "http://www.youtube.com/embed/dQw4w9WgXcQ" },
      config: { facade: false, consent: "functional" },
      granted: () => true
    });
    expect(insecure.frames).toEqual([]);
  });
});

describe("discovery", () => {
  const found = (html: string, settings?: Record<string, unknown>) =>
    discoverPlugins({
      importer: "public",
      only: ["embeds"],
      pages: [{ path: "a/index.html", html: page(html) }],
      ...(settings
        ? {
            existing: parsePluginsFile(
              JSON.stringify({
                version: 1,
                plugins: { embeds: { enabled: true, settings, source: "manual" } }
              })
            )
          }
        : {})
    });

  it("replaces known services' iframes with directives and turns the plugin on", () => {
    const result = found(
      '<p>Hi</p><iframe width="560" src="https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0" title="Tour" allowfullscreen></iframe><iframe src="https://player.vimeo.com/video/123456789"></iframe><iframe src="https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC?utm_source=oembed"></iframe>'
    );
    const html = result.replaced.get("a/index.html") ?? "";
    expect(html).toContain(
      '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Tour" -->'
    );
    expect(html).toContain('<!--#embed url="https://vimeo.com/123456789" -->');
    expect(html).toContain(
      '<!--#embed url="https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC" -->'
    );
    expect(html).not.toContain("<iframe");
    expect(result.config.plugins.embeds).toEqual({ enabled: true, settings: {}, source: "import" });
    expect(result.claims.map((claim) => claim.label)).toEqual(["youtube", "vimeo", "spotify"]);
  });

  it("handles the privacy address and a self-closed iframe, and leaves other iframes alone", () => {
    const result = found(
      '<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk"/><iframe src="https://maps.example.com/embed/xyz"></iframe>'
    );
    const html = result.replaced.get("a/index.html") ?? "";
    expect(html).toContain("watch?v=abcdefghijk");
    expect(html).toContain("maps.example.com");
  });

  it("does not claim lookalike hostnames or an iframe that is not on the page", () => {
    const result = found(
      '<iframe src="https://attacker.youtube.com/embed/dQw4w9WgXcQ"></iframe><iframe src="https://player.vimeo.com.attacker.test/video/123456789"></iframe>'
    );
    expect(result.claims).toEqual([]);
    expect(result.replaced.size).toBe(0);
    expect(result.config.plugins.embeds).toBeUndefined();
  });

  it("converts a SoundCloud share dialog player, which names its track by an API address", () => {
    const result = found(
      '<iframe width="100%" height="166" src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/1234567&color=%23ff5500&auto_play=false" title="SoundCloud player"></iframe>'
    );
    const html = result.replaced.get("a/index.html") ?? "";
    expect(html).toContain('<!--#embed url="https://api.soundcloud.com/tracks/1234567" -->');
    expect(html).not.toContain("<iframe");
    expect(result.claims.map((claim) => claim.label)).toEqual(["soundcloud"]);
    const { out } = build({}, result.replaced.get("a/index.html") ?? "");
    expect(out).toContain('data-provider="soundcloud"');
    expect(out).toContain('data-url="https://api.soundcloud.com/tracks/1234567"');
  });

  it("leaves a title that only names the player out of the directive, so the title from oEmbed is used", () => {
    const html =
      found(
        '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="YouTube video player"></iframe>' +
          '<iframe src="https://player.vimeo.com/video/123456789" title="Harbor reel"></iframe>'
      ).replaced.get("a/index.html") ?? "";
    expect(html).toContain('<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" -->');
    expect(html).toContain('<!--#embed url="https://vimeo.com/123456789" title="Harbor reel" -->');
    const { out } = build(
      {},
      page(
        '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="YouTube video player" -->'
      )
    );
    expect(out).not.toContain("data-title");
    expect(out).toContain(">YouTube link</a>");
  });

  it.each([
    ["an id", ["vimeo"]],
    ["a host", ["player.vimeo.com", "www.youtube.com"]],
    ["nothing the page uses", ["spotify"]]
  ])(
    "treats services as the import step does when providers are limited by %s",
    (_name, providers) => {
      const iframes =
        '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>' +
        '<iframe src="https://player.vimeo.com/video/123456789"></iframe>' +
        '<iframe src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1"></iframe>';
      const settings = { providers };
      const result = found(iframes, settings);
      const body = page(iframes);
      const viaStep = convertEmbedIframes(body, embedSettingsSchema.parse(settings));
      expect(result.replaced.get("a/index.html") ?? body).toBe(viaStep);
    }
  );

  it("keeps a service the site's providers leave out as the iframe it was, and claims the rest", () => {
    const result = found(
      '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe><iframe src="https://player.vimeo.com/video/123456789"></iframe>',
      { providers: ["vimeo"] }
    );
    const html = result.replaced.get("a/index.html") ?? "";
    expect(html).toContain("youtube.com/embed/dQw4w9WgXcQ");
    expect(html).toContain('<!--#embed url="https://vimeo.com/123456789" -->');
    expect(result.claims.map((claim) => claim.label)).toEqual(["vimeo"]);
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
