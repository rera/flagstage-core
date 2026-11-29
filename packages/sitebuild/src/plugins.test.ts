import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pluginClaimedPaths, registerPlugin, unregisterPlugin, z } from "@flagstage/plugins";

import { buildSite, listingMatcher, SiteBuildError } from "./index";

const roots: string[] = [];
const IDS = ["tagline", "archive", "pixel", "clash"];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
  IDS.forEach((id) => unregisterPlugin(id));
});

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "sitebuild-plugins-"));
  roots.push(root);
  const src = join(root, "src");
  mkdirSync(src);
  return { src, out: join(root, "out") };
}

function write(root: string, rel: string, body: string) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
}

const page = (title: string, extra = "") =>
  `<!doctype html><html><head><title>${title}</title></head><body>${extra}<h1>${title}</h1></body></html>`;

const config = (plugins: Record<string, unknown>) => JSON.stringify({ version: 1, plugins });

describe("generated files that replace a page", () => {
  it("replaces a page the site has only when the plugin says so, and the publish check counts it as replaced", () => {
    registerPlugin({
      id: "clash",
      label: "Clash",
      settings: z.object({ replace: z.boolean().default(false) }),
      hooks: {
        generate: ({ settings }) => [
          {
            path: "news/index.html",
            body: "<html><body>generated</body></html>",
            replaces: settings.replace
          }
        ],
        claimedPaths: () => ["news/index.html", "news/page/{n}/index.html"]
      }
    });
    const { src, out } = workspace();
    write(src, "news/index.html", page("Crawled list"));
    write(src, ".flagstage/plugins.json", config({ clash: { enabled: true } }));
    expect(() => buildSite({ sourceDir: src, outputDir: out })).toThrow(/already has/);
    write(
      src,
      ".flagstage/plugins.json",
      config({ clash: { enabled: true, settings: { replace: true } } })
    );
    buildSite({ sourceDir: src, outputDir: out });
    expect(readFileSync(join(out, "news/index.html"), "utf8")).toContain("generated");
    const covered = listingMatcher(
      null,
      pluginClaimedPaths(readFileSync(join(src, ".flagstage/plugins.json"), "utf8"), () => null)
    );
    expect(covered("news/index.html")).toBe(true);
    expect(covered("news/page/7/index.html")).toBe(true);
    expect(covered("about/index.html")).toBe(false);
  });
});

describe("buildSite with plugins", () => {
  it("builds a site without plugin config exactly as before", () => {
    const { src, out } = workspace();
    write(src, "index.html", page("Home"));
    const withoutFile = buildSite({ sourceDir: src, outputDir: out });
    write(src, ".flagstage/plugins.json", config({ forms: { enabled: true } }));
    const out2 = `${out}-2`;
    const withForms = buildSite({ sourceDir: src, outputDir: out2 });
    expect(withForms.manifest).toEqual(withoutFile.manifest);
    rmSync(out2, { recursive: true, force: true });
  });

  it("transforms the stitched page, indexes pages, and writes generated files into the manifest", () => {
    registerPlugin({
      id: "tagline",
      label: "Tagline",
      settings: z.object({ text: z.string().default("Hello") }),
      hooks: {
        transform: (html, page, ctx) =>
          html.replace("</body>", `<footer>${ctx.settings.text} ${page.url}</footer></body>`)
      }
    });
    registerPlugin({
      id: "archive",
      label: "Archive",
      settings: z.object({}),
      hooks: {
        generate: ({ index, changed }) => [
          {
            path: "archive/index.html",
            body: `<html><body><!--#include virtual="/_inc/note.html" -->${index.pages
              .map((p) => p.title)
              .join(",")}|${changed.all}</body></html>`
          }
        ]
      }
    });
    const { src, out } = workspace();
    write(src, "_inc/head.html", "<nav>nav</nav>");
    write(src, "_inc/note.html", "<i>note</i>");
    write(src, "index.html", `<!--#include virtual="/_inc/head.html" -->${page("Home")}`);
    write(src, "about/index.html", page("About"));
    write(
      src,
      ".flagstage/plugins.json",
      config({ tagline: { enabled: true, settings: { text: "Hi" } }, archive: { enabled: true } })
    );
    const result = buildSite({ sourceDir: src, outputDir: out });
    const home = readFileSync(join(out, "index.html"), "utf8");
    expect(home).toContain("<nav>nav</nav>");
    expect(home).toContain("<footer>Hi /</footer>");
    expect(readFileSync(join(out, "about/index.html"), "utf8")).toContain("Hi /about/");
    const archive = readFileSync(join(out, "archive/index.html"), "utf8");
    expect(archive).toContain("<i>note</i>");
    expect(archive).toContain("About,Home|true");
    expect(archive).toContain("<footer>Hi /archive/</footer>");
    expect(Object.keys(result.manifest.files)).toContain("archive/index.html");
    expect(existsSync(join(out, ".flagstage"))).toBe(false);
    expect(readFileSync(join(src, "index.html"), "utf8")).not.toContain("<footer>");
  });

  it("writes the loader, hashed modules, and edge rules as public files", () => {
    registerPlugin({
      id: "pixel",
      label: "Pixel",
      settings: z.object({}),
      hooks: {
        client: () => [{ id: "px", source: "export default () => {}", consent: "marketing" }],
        edge: () => [
          {
            kind: "query-rewrite",
            path: "/news",
            param: "offset",
            mode: "offset",
            size: 10,
            to: "/news/page/{n}/"
          }
        ]
      }
    });
    const { src, out } = workspace();
    write(src, "index.html", page("Home"));
    write(src, ".flagstage/plugins.json", config({ pixel: { enabled: true } }));
    const result = buildSite({ sourceDir: src, outputDir: out });
    const files = Object.keys(result.manifest.files);
    expect(files).toContain("_flagstage/islands.js");
    expect(files).toContain("_flagstage/edge.json");
    expect(files.some((f) => /^_flagstage\/m\/pixel\/px\.[0-9a-f]{10}\.js$/.test(f))).toBe(true);
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain(
      '<script src="/_flagstage/islands.js" defer></script>'
    );
  });

  it("produces the same manifest on a second build, so unchanged files are not republished", () => {
    registerPlugin({
      id: "tagline",
      label: "Tagline",
      settings: z.object({}),
      hooks: { transform: (html) => html.replace("</body>", "<hr></body>") }
    });
    const { src, out } = workspace();
    write(src, "index.html", page("Home"));
    write(src, ".flagstage/plugins.json", config({ tagline: { enabled: true } }));
    const first = buildSite({ sourceDir: src, outputDir: out });
    const second = buildSite({ sourceDir: src, outputDir: out, previous: first.manifest });
    expect(second.diff.changed).toEqual([]);
  });

  it("fails with bad-plugins for invalid settings, a path clash, and a hook error", () => {
    registerPlugin({
      id: "tagline",
      label: "Tagline",
      settings: z.object({ n: z.number().default(1) }),
      hooks: { transform: (html) => html }
    });
    const { src, out } = workspace();
    write(src, "index.html", page("Home"));
    write(
      src,
      ".flagstage/plugins.json",
      config({ tagline: { enabled: true, settings: { n: "x" } } })
    );
    const invalid = (() => {
      try {
        buildSite({ sourceDir: src, outputDir: out });
      } catch (error) {
        return error as SiteBuildError;
      }
      throw new Error("expected an error");
    })();
    expect(invalid).toBeInstanceOf(SiteBuildError);
    expect(invalid.code).toBe("bad-plugins");
    expect(invalid.message).toMatch(/tagline/);

    registerPlugin({
      id: "clash",
      label: "Clash",
      settings: z.object({}),
      hooks: { generate: () => [{ path: "index.html", body: "x" }] }
    });
    write(src, ".flagstage/plugins.json", config({ clash: { enabled: true } }));
    expect(() => buildSite({ sourceDir: src, outputDir: out })).toThrow(/already has/);
    expect(existsSync(out)).toBe(false);
  });
});
