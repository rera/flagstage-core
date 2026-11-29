import { describe, expect, it } from "vitest";

import { runPluginTool } from "../agent";
import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import { resolveEdge } from "../edge";
import { getPlugin } from "../registry";
import { describeSettings } from "../settings-form";
import "../index";
import { REDIRECT_MAP_KIND, followsMoves, redirectsAfterMoves } from "./redirects";

const config = (settings: Record<string, unknown>) =>
  JSON.stringify({ version: 1, plugins: { redirects: { enabled: true, settings } } });

function build(settings: Record<string, unknown>, files: Record<string, string> = {}) {
  const pb = PluginBuild.create({
    configText: config(settings),
    readFile: (path) => files[path] ?? null
  });
  const out = new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
  const rules = out.has("_flagstage/edge.json")
    ? JSON.parse(out.get("_flagstage/edge.json") ?? "{}").rules
    : [];
  return { out, rules };
}

describe("settings", () => {
  const schema = () => getPlugin("redirects")!.settings;

  it("draws the rules as one entry per line", () => {
    const rules = describeSettings(schema()).find((field) => field.name === "rules");
    expect(rules).toMatchObject({ type: "list", defaultValue: [] });
    expect(rules?.help).toContain("/old/*");
  });

  it("saves a rule list that parses and says which line is wrong when it does not", () => {
    expect(schema().safeParse({ rules: ["/a /b", "/c/* /d/$1 302", "/e 410"] }).success).toBe(true);
    const bad = schema().safeParse({ rules: ["/a /b", "nope /c"] });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad)).toContain("Rule 2");
  });
});

describe("edge rules", () => {
  it("turns each line into a rule, exact paths before patterns", () => {
    const { rules } = build({
      rules: ["/news/* /stories/$1", "/old /new", "/gone 410", "/tmp /here 302"]
    });
    expect(rules).toEqual([
      { kind: "redirect", from: "/old", to: "/new", keepQuery: true },
      { kind: "gone", from: "/gone" },
      { kind: "redirect", from: "/tmp", to: "/here", status: 302, keepQuery: true },
      { kind: "redirect", from: "/news/*", to: "/stories/$1", keepQuery: true }
    ]);
  });

  it("puts the pattern with the longer fixed start first, so every host picks the same one", () => {
    const { rules } = build({
      rules: ["/a/* /one/$1", "/a/b/* /two/$1", "/a/b/c/* /three/$1"],
      keepQuery: false
    });
    expect(rules.map((rule: { from: string }) => rule.from)).toEqual([
      "/a/b/c/*",
      "/a/b/*",
      "/a/*"
    ]);
  });

  it("leaves the query string alone when keepQuery is off", () => {
    expect(build({ rules: ["/a /b"], keepQuery: false }).rules).toEqual([
      { kind: "redirect", from: "/a", to: "/b" }
    ]);
  });

  it("resolves an imported map of hundreds of rules, wildcards included, at the edge", () => {
    const lines: string[] = [];
    for (let i = 0; i < 600; i += 1) {
      lines.push(i % 4 === 0 ? `/legacy-${i}/* /current-${i}/$1` : `/legacy-${i} /current-${i}`);
    }
    const { rules } = build({ rules: lines });
    expect(rules).toHaveLength(600);
    expect(resolveEdge(rules, "/legacy-301", new URLSearchParams())).toMatchObject({
      to: "/current-301"
    });
    expect(resolveEdge(rules, "/legacy-400/a/b", new URLSearchParams("utm=1"))).toMatchObject({
      to: "/current-400/a/b?utm=1",
      status: 301
    });
    expect(resolveEdge(rules, "/legacy-601", new URLSearchParams())).toBeNull();
  });
});

describe("404 and 410 pages", () => {
  it("builds both, with the site's own words, marked noindex", () => {
    const { out } = build({ notFoundTitle: "Lost <it>", goneMessage: "Removed." });
    expect(out.get("404.html")).toContain("<title>Lost &lt;it&gt;</title>");
    expect(out.get("404.html")).toContain('<meta name="robots" content="noindex">');
    expect(out.get("410.html")).toContain("Removed.");
  });

  it("leaves a page the site already has alone, so an editor can restyle it", () => {
    const { out } = build({}, { "404.html": "<p>own</p>" });
    expect(out.has("404.html")).toBe(false);
    expect(out.has("410.html")).toBe(true);
  });

  it("can be turned off", () => {
    const { out } = build({ errorPages: false });
    expect(out.has("404.html")).toBe(false);
    expect(out.has("410.html")).toBe(false);
  });
});

describe("import discovery", () => {
  const mapPage = (rules: Array<{ fromPath: string; toPath: string }>) => ({
    path: ".flagstage/redirect-map",
    html: "",
    source: { kind: REDIRECT_MAP_KIND, data: { rules } }
  });

  it("turns an importer's redirect map into the site's rules and switches the plugin on", () => {
    const found = discoverPlugins({
      importer: "contentful",
      pages: [mapPage([{ fromPath: "/story/old", toPath: "/story/new" }])]
    });
    expect(found.config.plugins.redirects).toEqual({
      enabled: true,
      settings: { rules: ["/story/old /story/new"] },
      source: "import"
    });
    expect(found.report.accepted.map((claim) => claim.evidence)).toContain(
      "1 redirect from the source site."
    );
  });

  it("keeps earlier rules on a re-import, chains them to the newest address, and drops a rule for a page that came back", () => {
    const found = discoverPlugins({
      importer: "contentful",
      pages: [
        {
          path: "story/c/index.html",
          html: "<html><body>c</body></html>"
        },
        {
          path: "story/a/index.html",
          html: "<html><body>a is back</body></html>"
        },
        mapPage([{ fromPath: "/story/b", toPath: "/story/c" }])
      ],
      existing: {
        version: 1,
        plugins: {
          redirects: {
            enabled: true,
            source: "import",
            settings: { rules: ["/story/a /story/b", "/other /elsewhere"], keepQuery: false }
          }
        }
      }
    });
    expect(found.config.plugins.redirects?.settings).toEqual({
      rules: ["/other /elsewhere", "/story/b /story/c"],
      keepQuery: false
    });
  });

  it("adds an import's new rules to rules a person wrote, and never changes theirs", () => {
    const found = discoverPlugins({
      importer: "contentful",
      pages: [
        { path: "story/c/index.html", html: "<html><body>c</body></html>" },
        { path: "promo/index.html", html: "<html><body>promo is a page now</body></html>" },
        mapPage([
          { fromPath: "/story/b", toPath: "/story/c" },
          { fromPath: "/story/a", toPath: "/story/z" },
          { fromPath: "/hand/", toPath: "/story/c" },
          { fromPath: "/story/y", toPath: "/story/b-old" },
          { fromPath: "/story/c", toPath: "/elsewhere" }
        ])
      ],
      existing: {
        version: 1,
        plugins: {
          redirects: {
            enabled: true,
            source: "manual",
            settings: {
              keepQuery: false,
              rules: [
                "# kept by hand",
                "/story/a,/story/b",
                "/promo /sale 302",
                "/hand /mine",
                "/story/b-old /story/y"
              ]
            }
          }
        }
      }
    });
    expect(found.config.plugins.redirects).toEqual({
      enabled: true,
      source: "manual",
      settings: {
        keepQuery: false,
        rules: [
          "# kept by hand",
          "/story/a,/story/b",
          "/promo /sale 302",
          "/hand /mine",
          "/story/b-old /story/y",
          "/story/b /story/c"
        ]
      }
    });
  });

  it("does nothing for a page with no redirect map", () => {
    const found = discoverPlugins({
      importer: "x",
      pages: [{ path: "index.html", html: "<html></html>" }]
    });
    expect(found.config.plugins.redirects).toBeUndefined();
  });
});

describe("moved pages", () => {
  const on = (settings: Record<string, unknown> = {}) => config(settings);

  it("adds a 301 from the old address, in the same config file", () => {
    const next = redirectsAfterMoves(on(), [{ from: "/about.html", to: "/about-us/" }]);
    expect(JSON.parse(next ?? "{}").plugins.redirects.settings.rules).toEqual([
      "/about.html /about-us/"
    ]);
  });

  it("keeps who set the entry, and the other settings", () => {
    const text = JSON.stringify({
      version: 1,
      plugins: {
        redirects: {
          enabled: true,
          source: "manual",
          settings: { keepQuery: false, rules: ["/x /y"] }
        }
      }
    });
    const next = JSON.parse(redirectsAfterMoves(text, [{ from: "/a", to: "/b" }]) ?? "{}");
    expect(next.plugins.redirects).toMatchObject({
      source: "manual",
      settings: { keepQuery: false, rules: ["/x /y", "/a /b"] }
    });
  });

  it("does nothing when the plugin is off, slugChanges is off, or the site has no config", () => {
    const move = [{ from: "/a", to: "/b" }];
    expect(redirectsAfterMoves(null, move)).toBeNull();
    expect(
      redirectsAfterMoves(
        JSON.stringify({ version: 1, plugins: { redirects: { enabled: false } } }),
        move
      )
    ).toBeNull();
    expect(redirectsAfterMoves(on({ slugChanges: false }), move)).toBeNull();
    expect(followsMoves(on({ slugChanges: false }))).toBe(false);
    expect(followsMoves(on())).toBe(true);
  });

  it("drops a rule when a page is written at its address again", () => {
    const next = redirectsAfterMoves(on({ rules: ["/a /b", "/c /d"] }), [], ["/a"]);
    expect(JSON.parse(next ?? "{}").plugins.redirects.settings.rules).toEqual(["/c /d"]);
  });
});

describe("editor tools", () => {
  const io = (files: Record<string, string>) => ({
    read: (path: string) => files[path] ?? null,
    write: (path: string, text: string) => void (files[path] = text),
    list: () => Object.keys(files)
  });
  const rulesOf = (files: Record<string, string>) =>
    JSON.parse(files[".flagstage/plugins.json"] ?? "{}").plugins.redirects.settings.rules;

  it("adds one redirect and records it as a person's setting", () => {
    const files = { ".flagstage/plugins.json": config({}) };
    const result = runPluginTool("redirects_add", { from: "/a/*", to: "/b/$1" }, io(files));
    expect(result?.error).toBeUndefined();
    expect(rulesOf(files)).toEqual(["/a/* /b/$1"]);
    expect(JSON.parse(files[".flagstage/plugins.json"] ?? "{}").plugins.redirects.source).toBe(
      "manual"
    );
  });

  it("imports a CSV or JSON map and reports what it skipped", () => {
    const files = { ".flagstage/plugins.json": config({ rules: ["/keep /me"] }) };
    const csv = runPluginTool(
      "redirects_import_map",
      { text: "from,to,status\n/a,/b,301\n/bad\n/c/*,/d/$1,302" },
      io(files)
    );
    expect(csv?.body).toMatchObject({ added: 2 });
    expect(rulesOf(files)).toEqual(["/keep /me", "/a /b", "/c/* /d/$1 302"]);
    runPluginTool("redirects_import_map", { text: '{"/j":"/k"}' }, io(files));
    expect(rulesOf(files)).toContain("/j /k");
  });

  it("refuses a map with nothing usable, and a rule that is wrong", () => {
    const files = { ".flagstage/plugins.json": config({}) };
    expect(runPluginTool("redirects_import_map", { text: "nope" }, io(files))?.error).toBeTruthy();
    expect(runPluginTool("redirects_add", { from: "x", to: "/y" }, io(files))?.error).toBeTruthy();
    expect(files[".flagstage/plugins.json"]).toBe(config({}));
  });

  it("removes the redirect that starts at a path", () => {
    const files = { ".flagstage/plugins.json": config({ rules: ["/a /b", "/c /d"] }) };
    runPluginTool("redirects_remove", { from: "/a" }, io(files));
    expect(rulesOf(files)).toEqual(["/c /d"]);
    expect(runPluginTool("redirects_remove", { from: "/zzz" }, io(files))?.error).toBeTruthy();
  });
});
