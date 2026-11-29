import { describe, expect, it } from "vitest";

import { findAreas } from "./areas";
import { discoverPlugins } from "./discover";
import "./index";

const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const attrs = (id: string, kind: string, config: Record<string, unknown>) =>
  `data-flagstage-area="${id}" data-flagstage-kind="${kind}" data-flagstage-config="${JSON.stringify(
    config
  )
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")}"`;

describe("findAreas", () => {
  it("reads the id, kind, config, and range of each area, whatever the tag", () => {
    const html = page(
      `<p>a</p><div ${attrs("video:1", "video", { provider: "youtube", id: "x" })}></div>` +
        `<aside ${attrs("related:2", "related", { note: "a > b & <c>" })}><ul><li>x</li></ul></aside>`
    );
    const areas = findAreas(html);
    expect(areas.map((area) => [area.id, area.kind])).toEqual([
      ["video:1", "video"],
      ["related:2", "related"]
    ]);
    expect(areas[0]?.config).toEqual({ provider: "youtube", id: "x" });
    expect(areas[1]?.config).toEqual({ note: "a > b & <c>" });
    const region = areas[1]?.region;
    expect(html.slice(region?.start, region?.end)).toMatch(/^<aside .*<\/aside>$/);
    expect(areas[1]?.inner).toBe("<ul><li>x</li></ul>");
  });

  it("ends an area at its own closing tag when the markup inside nests the same tag", () => {
    const html = page(
      `<div ${attrs("embed:1", "embed", {})}><div><div>deep</div></div></div><div>after</div>`
    );
    const [area] = findAreas(html);
    expect(html.slice(area?.region.start, area?.region.end)).toBe(
      `<div ${attrs("embed:1", "embed", {})}><div><div>deep</div></div></div>`
    );
  });

  it("ignores tag-shaped text inside scripts when locating an area's closing tag", () => {
    const marker = `<div ${attrs("embed:1", "embed", {})}><script>window.widget = "<div>";</script></div>`;
    const html = page(`${marker}<div>after</div>`);
    const [area] = findAreas(html);
    expect(html.slice(area?.region.start, area?.region.end)).toBe(marker);
  });

  it("filters by kind, tolerates a missing config, and skips an area that never closes", () => {
    const html = page(
      `<div data-flagstage-area="template:video" data-flagstage-kind="video"></div><div ${attrs("f:1", "form", {})}>`
    );
    expect(findAreas(html, ["form"])).toEqual([]);
    expect(findAreas(html, ["video"])[0]?.config).toEqual({});
    expect(findAreas("<p>none</p>")).toEqual([]);
  });
});

describe("plugins claim the areas an importer leaves", () => {
  const found = (html: string, only: string[]) =>
    discoverPlugins({
      importer: "contentful",
      only,
      pages: [{ path: "a/index.html", html: page(html) }]
    });

  it("Embeds turns a video area into its directive and records the provider", () => {
    const result = found(
      `<div ${attrs("video:1", "video", { provider: "YouTube", id: "dQw4w9WgXcQ", title: "Tour" })}></div>`,
      ["embeds"]
    );
    expect(result.replaced.get("a/index.html")).toContain(
      '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Tour" -->'
    );
    expect(result.replaced.get("a/index.html")).not.toContain("data-flagstage-area");
    expect(result.config.plugins.embeds).toEqual({ enabled: true, settings: {}, source: "import" });
  });

  it("Embeds resolves a template video area from the page's structured source", () => {
    const result = discoverPlugins({
      importer: "contentful",
      only: ["embeds"],
      pages: [
        {
          path: "a/index.html",
          html: page(
            '<div data-flagstage-area="template:video" data-flagstage-kind="video"></div>'
          ),
          source: {
            kind: "contentful.entry",
            data: {
              fields: {
                hero: { provider: "YouTube", id: "dQw4w9WgXcQ", title: "Venue tour" }
              }
            }
          }
        }
      ]
    });
    expect(result.replaced.get("a/index.html")).toContain(
      '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Venue tour" -->'
    );
  });

  it("Embeds leaves a provider it does not know, or a bad id, alone", () => {
    const result = found(
      `<div ${attrs("video:1", "video", { provider: "wistia", id: "abc123456" })}></div>` +
        `<div ${attrs("video:2", "video", { provider: "vimeo", id: "not-a-number" })}></div>`,
      ["embeds"]
    );
    expect(result.claims).toEqual([]);
  });

  it("does not replace an explicitly unsupported area with another source video", () => {
    const result = discoverPlugins({
      importer: "contentful",
      only: ["embeds"],
      pages: [
        {
          path: "a/index.html",
          html: page(
            `<div ${attrs("video:1", "video", { provider: "wistia", id: "abc123456" })}></div>`
          ),
          source: {
            kind: "contentful.entry",
            data: { fields: { hero: { provider: "youtube", id: "dQw4w9WgXcQ" } } }
          }
        }
      ]
    });
    expect(result.claims).toEqual([]);
    expect(result.replaced.size).toBe(0);
  });

  it("Forms claims a form area without replacing it", () => {
    const result = found(`<div ${attrs("form:1", "form", {})}></div>`, ["forms"]);
    expect(result.claims.map((claim) => claim.label)).toEqual(["form-area"]);
    expect(result.replaced.size).toBe(0);
    expect(result.config.plugins.forms?.enabled).toBe(true);
  });

  it("Pagination claims a list of links once the site has dated pages", () => {
    const dated = (n: number) => ({
      path: `story/${n}/index.html`,
      html: `<!doctype html><html><head><meta property="article:published_time" content="2026-01-0${n}T00:00:00Z"></head><body><aside ${attrs(
        "related:1",
        "related",
        {}
      )}><ul><li>x</li></ul></aside></body></html>`
    });
    const result = discoverPlugins({
      importer: "contentful",
      only: ["pagination"],
      pages: [dated(1), dated(2)]
    });
    expect(result.claims.filter((claim) => claim.label === "list-area")).toHaveLength(2);
    expect(result.config.plugins.pagination?.enabled).toBe(true);
  });

  it("Pagination drops its list claims when the site has fewer than two dated pages", () => {
    const result = found(`<aside ${attrs("related:1", "related", {})}><ul></ul></aside>`, [
      "pagination"
    ]);
    expect(result.claims).toEqual([]);
    expect(result.config.plugins.pagination).toBeUndefined();
  });
});
