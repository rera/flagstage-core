import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import "../index";
import { getPlugin } from "../registry";

const article = (title: string, body = "") =>
  `<!doctype html><html><head><title>${title}</title>
<script type="application/ld+json">${JSON.stringify({ "@type": "Article", headline: title, datePublished: "2026-01-01" })}</script></head><body><h1>${title}</h1>${body}</body></html>`;

const SITE: Record<string, string> = {
  "news/one/index.html": article("One"),
  "news/two/index.html": article("Two"),
  "news/three/index.html": article("Three")
};

function render(lists: unknown[], html: string) {
  const build = PluginBuild.create({
    configText: JSON.stringify({
      version: 1,
      plugins: { curated: { enabled: true, settings: { lists } } }
    }),
    readFile: () => null
  });
  for (const [path, body] of Object.entries(SITE)) build?.page(path, body);
  build?.page("index.html", article("Home", html));
  return new Map((build?.finish() ?? []).map((file) => [file.path, String(file.body)]));
}

const block = (list: string) =>
  `<!--#collection source="curated" list="${list}" -->{{#if slot.lead}}<h2>{{title}}</h2>{{else}}<p>{{position}} {{title}}</p>{{/if}}<!--#collection /-->`;

describe("the curated collection source", () => {
  it("shows the lead first and the top items after it, in the order an editor set", () => {
    const out = render(
      [{ id: "home", lead: "/news/three/", top: ["/news/one", "news/two/index.html"] }],
      block("home")
    );
    expect(out.get("index.html")).toContain("<h2>Three</h2><p>2 One</p><p>3 Two</p>");
  });

  it("finds a page by id, and does not repeat one that is pinned twice", () => {
    const out = render(
      [{ id: "home", lead: "news/one/index.html", top: ["/news/one/", "news/two/index.html"] }],
      block("home")
    );
    expect(out.get("index.html")).toContain("<h2>One</h2><p>2 Two</p>");
  });

  it("skips a pin that is not in the site, so a published page does not break", () => {
    const out = render(
      [{ id: "home", lead: "/gone", top: ["/news/two", "/also-gone"] }],
      block("home")
    );
    expect(out.get("index.html")).toContain("<p>1 Two</p>");
    expect(out.get("index.html")).not.toContain("gone");
  });

  it("limits the block like any other", () => {
    const out = render(
      [{ id: "home", lead: "/news/one", top: ["/news/two", "/news/three"] }],
      block("home").replace("list=", 'limit="2" list=')
    );
    expect(out.get("index.html")).toContain("<h2>One</h2><p>2 Two</p>");
    expect(out.get("index.html")).not.toContain("Three");
  });

  it("fails clearly for a list that does not exist or a block with no list", () => {
    expect(() => render([], block("home"))).toThrow(/Curated plugin has no list "home"/);
    expect(() => render([], '<!--#collection source="curated" /-->')).toThrow(/needs list=/);
  });

  it("does not accept two lists with one id", () => {
    const plugin = getPlugin("curated");
    expect(plugin?.settings.safeParse({ lists: [{ id: "home" }, { id: "home" }] }).success).toBe(
      false
    );
    expect(plugin?.settings.safeParse({ lists: [{ id: "Home" }] }).success).toBe(false);
  });
});

describe("the pin tool", () => {
  const tool = getPlugin("curated")?.hooks.agentTools?.({ settings: {}, site: {} })[0];
  const run = (input: unknown, settings: unknown) => {
    const saved: unknown[] = [];
    const result = tool?.run({
      input,
      settings,
      setSettings: (next) => saved.push(next),
      read: () => null,
      write: () => undefined,
      list: () => []
    });
    return { result, saved };
  };

  it("creates a list, then changes only what it is given", () => {
    const created = run({ list: "home", lead: " /news/one ", top: ["/news/two"] }, { lists: [] });
    expect(created.saved[0]).toEqual({
      lists: [{ id: "home", title: "", lead: "/news/one", top: ["/news/two"] }]
    });
    const changed = run(
      { list: "home", lead: "/news/three" },
      { lists: [{ id: "home", title: "Top", lead: "/news/one", top: ["/news/two"] }] }
    );
    expect(changed.saved[0]).toEqual({
      lists: [{ id: "home", title: "Top", lead: "/news/three", top: ["/news/two"] }]
    });
  });

  it("refuses a list id that is not lowercase letters, digits, and dashes", () => {
    const { result, saved } = run({ list: "Home page" }, { lists: [] });
    expect(result).toMatchObject({ error: expect.stringContaining("list id") });
    expect(saved).toEqual([]);
  });
});

describe("discovery", () => {
  const home = (n: number) => ({
    path: n === 0 ? "index.html" : `section${n}/index.html`,
    url: `https://www.example.test/${n === 0 ? "" : `section${n}/`}`,
    html: article(
      "Home",
      `<section class="featured"><h2>Top stories</h2><ol class="top"><li class="slot"><a href="/news/one/">One</a></li><li class="slot"><a href="/news/two/">Two</a></li><li class="slot"><a href="/news/three/">Three</a></li></ol></section>`
    )
  });
  const content = Object.entries(SITE).map(([path, html]) => ({ path, html }));

  it("turns a featured list of imported pages into a curated list with a lead and top items", () => {
    const found = discoverPlugins({
      importer: "public",
      pages: [home(0), ...content],
      only: ["curated"]
    });
    expect(found.config.plugins.curated).toMatchObject({
      enabled: true,
      settings: { lists: [{ id: "home", lead: "/news/one/", top: ["/news/two/", "/news/three/"] }] }
    });
    expect(found.replaced.get("index.html")).toContain(
      '<ol class="top"><!--#collection source="curated" list="home" limit="3" --><li class="slot"><a href="{{url}}">{{title}}</a></li>\n<!--#collection /--></ol>'
    );
  });

  it("builds the discovered home page back into its list", () => {
    const found = discoverPlugins({
      importer: "public",
      pages: [home(0), ...content],
      only: ["curated"]
    });
    const build = PluginBuild.create({
      configText: JSON.stringify(found.config),
      readFile: () => null
    });
    build?.page("index.html", found.replaced.get("index.html") ?? "");
    for (const [path, html] of Object.entries(SITE)) build?.page(path, html);
    const out = new Map((build?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    expect(out.get("index.html")).toContain(
      '<li class="slot"><a href="/news/one/">One</a></li>\n<li class="slot"><a href="/news/two/">Two</a></li>\n<li class="slot"><a href="/news/three/">Three</a></li>'
    );
  });

  it("leaves a list alone when the pages it points at are not in the import", () => {
    const found = discoverPlugins({ importer: "public", pages: [home(0)], only: ["curated"] });
    expect(found.config.plugins.curated).toBeUndefined();
    expect(found.replaced.size).toBe(0);
  });

  it("gives each page's list its own id", () => {
    const found = discoverPlugins({
      importer: "public",
      pages: [home(0), home(1), ...content],
      only: ["curated"]
    });
    const lists = (found.config.plugins.curated?.settings as { lists: Array<{ id: string }> })
      .lists;
    expect(lists.map((list) => list.id).sort()).toEqual(["home", "section1"]);
  });
});
