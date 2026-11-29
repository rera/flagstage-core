import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { PluginBuild, PluginBuildError } from "./build";
import { PluginConfigError } from "./config";
import { LOADER_URL } from "./islands";
import { registerPlugin, unregisterPlugin } from "./registry";

const IDS = ["stamp", "lister", "other", "mod", "boom", "edgy"];
afterEach(() => IDS.forEach((id) => unregisterPlugin(id)));

const config = (plugins: Record<string, unknown>) => JSON.stringify({ version: 1, plugins });
const read = () => null;

const page = (title: string, extra = "") =>
  `<!doctype html><html><head><title>${title}</title>${extra}</head><body><h1>${title}</h1></body></html>`;

describe("PluginBuild.create", () => {
  it("is null when no enabled plugin has a build hook, so a plain site pays nothing", () => {
    registerPlugin({ id: "stamp", label: "Stamp", settings: z.object({}), defaultEnabled: true });
    expect(PluginBuild.create({ configText: null, readFile: read })).toBeNull();
  });

  it("is null when the plugin with hooks is off", () => {
    registerPlugin({
      id: "stamp",
      label: "Stamp",
      settings: z.object({}),
      hooks: { transform: (html) => html }
    });
    expect(PluginBuild.create({ configText: null, readFile: read })).toBeNull();
  });
});

describe("hooks", () => {
  it("indexes pages, lets a plugin add facts, and transforms in priority order", () => {
    const order: string[] = [];
    registerPlugin({
      id: "stamp",
      label: "Stamp",
      settings: z.object({ text: z.string().default("hi") }),
      priority: 5,
      hooks: {
        index: ({ facts }) => ({ words: facts.title.length }),
        transform: (html, page, ctx) => {
          order.push("stamp");
          return html.replace("</body>", `<p>${ctx.settings.text} ${page.url}</p></body>`);
        }
      }
    });
    registerPlugin({
      id: "other",
      label: "Other",
      settings: z.object({}),
      hooks: {
        transform: (html) => {
          order.push("other");
          return html;
        },
        generate: ({ index }) => [
          { path: "titles.txt", body: index.pages.map((p) => `${p.path}|${p.title}`).join("\n") }
        ]
      }
    });
    const build = PluginBuild.create({
      configText: config({
        stamp: { enabled: true, settings: { text: "yo" } },
        other: { enabled: true }
      }),
      readFile: read
    });
    const out = build?.page("news/story.html", page("Story"));
    expect(out).toContain("<p>yo /news/story.html</p>");
    expect(order).toEqual(["stamp", "other"]);
    build?.page("index.html", page("Home"));
    const files = build?.finish() ?? [];
    expect(files.map((f) => f.path)).toEqual(["titles.txt"]);
    expect(files[0]?.body).toBe("index.html|Home\nnews/story.html|Story");
  });

  it("ignores non-HTML paths and passes `changed` to generate", () => {
    let seen: { all: boolean; paths: string[] } | null = null;
    registerPlugin({
      id: "lister",
      label: "Lister",
      settings: z.object({}),
      hooks: {
        generate: ({ changed }) => {
          seen = { all: changed.all, paths: [...changed.paths] };
          return [];
        }
      }
    });
    const build = PluginBuild.create({
      configText: config({ lister: { enabled: true } }),
      readFile: read
    });
    expect(build?.page("style.css", "body{}")).toBe("body{}");
    build?.page("a.html", page("A"));
    build?.finish();
    expect(seen).toEqual({ all: true, paths: ["a.html"] });
    build?.finish({ changed: { all: false, paths: new Set(["a.html"]) } });
    expect(seen).toEqual({ all: false, paths: ["a.html"] });
  });

  it("transforms generated HTML after `prepare`, and gives generate a file reader", () => {
    registerPlugin({
      id: "lister",
      label: "Lister",
      settings: z.object({}),
      hooks: {
        generate: ({ readFile }) => [
          { path: "list/index.html", body: `<html><body>${readFile("data.txt")}</body></html>` }
        ],
        transform: (html) => html.replace("<body>", "<body data-t>")
      }
    });
    const build = PluginBuild.create({
      configText: config({ lister: { enabled: true } }),
      readFile: (path) => (path === "data.txt" ? "DATA" : null)
    });
    const [file] = build?.finish({ prepare: (_p, html) => html.replace("DATA", "STITCHED") }) ?? [];
    expect(file?.body).toBe("<html><body data-t>STITCHED</body></html>");
  });

  it("refuses two plugins that generate the same path, and unsafe or private paths", () => {
    const gen = (path: string) => ({ generate: () => [{ path, body: "x" }] });
    registerPlugin({ id: "lister", label: "A", settings: z.object({}), hooks: gen("same.txt") });
    registerPlugin({ id: "other", label: "B", settings: z.object({}), hooks: gen("same.txt") });
    const both = PluginBuild.create({
      configText: config({ lister: { enabled: true }, other: { enabled: true } }),
      readFile: read
    });
    expect(() => both?.finish()).toThrow(/both generate same\.txt/);
    for (const bad of [
      "../x.txt",
      "/abs.txt",
      "_inc/x.html",
      ".flagstage/x.json",
      "news/_inc/x.html",
      "news/.flagstage/x.json",
      "a//b.txt"
    ]) {
      registerPlugin({ id: "lister", label: "A", settings: z.object({}), hooks: gen(bad) });
      const one = PluginBuild.create({
        configText: config({ lister: { enabled: true } }),
        readFile: read
      });
      expect(() => one?.finish()).toThrow(PluginBuildError);
    }
  });

  it("wraps an error thrown by a hook with the plugin id", () => {
    registerPlugin({
      id: "boom",
      label: "Boom",
      settings: z.object({}),
      hooks: {
        transform: () => {
          throw new Error("kaput");
        }
      }
    });
    const build = PluginBuild.create({
      configText: config({ boom: { enabled: true } }),
      readFile: read
    });
    expect(() => build?.page("a.html", page("A"))).toThrow(/Plugin "boom" failed. kaput/);
  });

  it("throws a config error for invalid settings of an enabled plugin", () => {
    registerPlugin({
      id: "stamp",
      label: "Stamp",
      settings: z.object({ n: z.number().default(1) }),
      hooks: { transform: (html) => html }
    });
    expect(() =>
      PluginBuild.create({
        configText: config({ stamp: { enabled: true, settings: { n: "many" } } }),
        readFile: read
      })
    ).toThrow(PluginConfigError);
  });
});

describe("edge and client output", () => {
  it("writes edge rules to _flagstage/edge.json", () => {
    registerPlugin({
      id: "edgy",
      label: "Edgy",
      settings: z.object({}),
      hooks: { edge: () => [{ kind: "redirect", from: "/old", to: "/new" }] }
    });
    const build = PluginBuild.create({
      configText: config({ edgy: { enabled: true } }),
      readFile: read
    });
    const files = build?.finish() ?? [];
    expect(files.map((f) => f.path)).toEqual(["_flagstage/edge.json"]);
    expect(JSON.parse(String(files[0]?.body)).rules).toEqual([
      { kind: "redirect", from: "/old", to: "/new" }
    ]);
  });

  it("injects one loader script into every page and writes the loader and modules", () => {
    registerPlugin({
      id: "mod",
      label: "Mod",
      settings: z.object({ id: z.string().default("pixel-1") }),
      hooks: {
        client: (ctx) => [
          {
            id: "pixel",
            source: `export default function(c){window.__px=c}`,
            consent: "marketing",
            config: { id: ctx.settings.id }
          }
        ],
        consentDefaults: () => ({ marketing: false, functional: true })
      }
    });
    const build = PluginBuild.create({
      configText: config({ mod: { enabled: true } }),
      readFile: read
    });
    const out = build?.page("a.html", page("A")) ?? "";
    expect(out.match(new RegExp(LOADER_URL, "g"))).toHaveLength(1);
    expect(out.indexOf(LOADER_URL)).toBeLessThan(out.indexOf("</head>"));
    const files = build?.finish() ?? [];
    const paths = files.map((f) => f.path);
    expect(paths).toContain("_flagstage/islands.js");
    const moduleFile = paths.find((p) => /^_flagstage\/m\/mod\/pixel\.[0-9a-f]{10}\.js$/.test(p));
    expect(moduleFile).toBeTruthy();
    const loader = String(files.find((f) => f.path === "_flagstage/islands.js")?.body);
    expect(loader).toContain('"consent":"marketing"');
    expect(loader).toContain(`"src":"/${moduleFile}"`);
    expect(loader).toContain('"defaults":{"marketing":false,"functional":true}');
  });
});
