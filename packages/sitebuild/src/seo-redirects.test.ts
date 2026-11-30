import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseEdgeRules, resolveEdge } from "@flagstage/plugins";

import { buildSite } from "./index";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function write(root: string, rel: string, body: string) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
}

const page = (title: string, head = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body><h1>${title}</h1></body></html>`;

describe("SEO and Redirects in a site build", () => {
  it("builds sitemaps, robots, error pages, canonical links, and edge rules from the published source", () => {
    const root = mkdtempSync(join(tmpdir(), "sitebuild-seo-"));
    roots.push(root);
    const src = join(root, "src");
    const out = join(root, "out");
    write(src, "index.html", page("Home"));
    write(src, "story/one/index.html", page("One"));
    write(src, "draft/index.html", page("Draft", '<meta name="robots" content="noindex">'));
    write(
      src,
      ".flagstage/plugins.json",
      JSON.stringify({
        version: 1,
        plugins: {
          seo: {
            enabled: true,
            settings: { origin: "https://www.example.com", news: false, groupBy: "path" }
          },
          redirects: {
            enabled: true,
            settings: { rules: ["/legacy/* /story/$1/", "/retired 410"] }
          }
        }
      })
    );
    buildSite({ sourceDir: src, outputDir: out });
    const read = (rel: string) => readFileSync(join(out, rel), "utf8");

    expect(read("sitemap.xml")).toContain("https://www.example.com/sitemap-story.xml");
    const story = read("sitemap-story.xml");
    expect(story).toContain("https://www.example.com/story/one/");
    expect(read("sitemap-pages.xml")).not.toContain("draft");
    expect(read("robots.txt")).toContain("Sitemap: https://www.example.com/sitemap.xml");
    expect(read("story/one/index.html")).toContain(
      '<link rel="canonical" href="https://www.example.com/story/one/">'
    );
    expect(existsSync(join(out, "404.html"))).toBe(true);
    expect(existsSync(join(out, "410.html"))).toBe(true);

    const rules = parseEdgeRules(read("_flagstage/edge.json"));
    expect(resolveEdge(rules, "/legacy/one", new URLSearchParams())).toMatchObject({
      type: "redirect",
      to: "/story/one/",
      status: 301
    });
    expect(resolveEdge(rules, "/retired", new URLSearchParams())).toEqual({ type: "gone" });
  });
});
