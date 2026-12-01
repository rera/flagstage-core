import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { getPlugin } from "../registry";
import "../index";
import {
  conditionsSchema,
  globMatch,
  normalizePath,
  pageInfo,
  pageMatches
} from "./tags-conditions";
import { tagModules } from "./tags";
import { tagIssues } from "./tags-rules";

const parse = (value: Record<string, unknown>) =>
  getPlugin("tags")!.settings.parse(value) as Parameters<typeof tagModules>[0];

const APP = "https://app.example.net";

function build(value: Record<string, unknown>, site = { appOrigin: APP }) {
  const pb = PluginBuild.create({
    configText: JSON.stringify({
      version: 1,
      plugins: { seo: { enabled: false }, tags: { enabled: true, settings: value } }
    }),
    site,
    readFile: () => null
  });
  const page = (path: string, html: string) => pb?.page(path, html) ?? "";
  const files = () => new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
  return { page, files };
}

const PAGE = "<!doctype html><html><head><title>Hi</title></head><body><h1>Hi</h1></body></html>";

describe("settings written before these controls existed", () => {
  it("parse without a migration, with every control off or open", () => {
    const old = parse({
      consentMode: "opt-out",
      gtmContainerId: "GTM-ABC1234",
      customTags: [{ id: "chat", src: "https://chat.example.com/w.js", consent: "functional" }]
    });
    expect(old).toMatchObject({
      googleConsentMode: false,
      consentPlatform: "",
      liveHosts: [],
      runOnPreview: false,
      platformConditions: {}
    });
    expect(old.customTags[0]).toMatchObject({
      enabled: true,
      placement: "head",
      conditions: {
        include: { paths: [], hosts: [], pageTypes: [], collections: [] },
        exclude: { paths: [], hosts: [], pageTypes: [], collections: [] }
      }
    });
  });

  it("builds a plain tag exactly as before: one module, no scope, nothing in the page", () => {
    const { page, files } = build({ ga4MeasurementId: "G-ABC1234567" });
    const out = page("index.html", PAGE);
    expect(out).toBe(
      PAGE.replace("</head>", '<script src="/_flagstage/islands.js" defer></script>\n</head>')
    );
    const manifest = files().get("_flagstage/islands.js") ?? "";
    expect(manifest).not.toContain('"scoped"');
  });

  it("rejects what cannot work", () => {
    const check = (value: Record<string, unknown>) =>
      getPlugin("tags")!.settings.safeParse(value).success;
    expect(check({ consentPlatform: "onetrust" })).toBe(true);
    expect(check({ consentPlatform: "nope" })).toBe(false);
    expect(check({ liveHosts: ["www.example.com", "*.example.org"] })).toBe(true);
    expect(check({ liveHosts: ["https://www.example.com/"] })).toBe(false);
    expect(check({ platformConditions: { "meta-pixel": { include: { paths: ["/a"] } } } })).toBe(
      true
    );
    expect(check({ platformConditions: { hotjar: {} } })).toBe(false);
    const tag = (extra: object) => ({ customTags: [{ id: "a", inline: "1", ...extra }] });
    expect(check(tag({ placement: "body-end" }))).toBe(true);
    expect(check(tag({ placement: "footer" }))).toBe(false);
    expect(check(tag({ conditions: { include: { paths: ["pricing"] } } }))).toBe(false);
    expect(check(tag({ conditions: { include: { pageTypes: ["post"] } } }))).toBe(false);
  });
});

describe("conditions", () => {
  const facts = (extra: object = {}) => ({
    path: "x.html",
    url: "/x",
    title: "",
    description: "",
    date: "",
    section: "",
    tags: [],
    image: "",
    fields: {},
    ...extra
  });
  const matches = (conditions: object, url: string, extra: object = {}): boolean =>
    pageMatches(conditionsSchema.parse(conditions), pageInfo(url, facts(extra)));

  it("matches * as any run of characters, and treats a page and its file as one", () => {
    expect(globMatch("/blog/*", "/blog/a/b")).toBe(true);
    expect(globMatch("/blog/*", "/blog")).toBe(false);
    expect(globMatch("/a*c*e", "/abcde")).toBe(true);
    expect(globMatch("/a*c*e", "/aedc")).toBe(false);
    expect(globMatch("/pricing", "/pricing/")).toBe(false);
    expect(normalizePath("/blog/post.html")).toBe("/blog/post");
    expect(normalizePath("/blog/")).toBe("/blog");
    expect(normalizePath("/index.html")).toBe("/");
    expect(normalizePath("/")).toBe("/");
    expect(matches({ include: { paths: ["/pricing"] } }, "/pricing.html")).toBe(true);
    expect(matches({ include: { paths: ["/pricing/"] } }, "/pricing/")).toBe(true);
    expect(matches({ include: { paths: ["/blog"] } }, "/blog/")).toBe(true);
  });

  it("runs everywhere with no conditions", () => {
    expect(matches({}, "/anything")).toBe(true);
  });

  it("requires every list in include that has entries, and any entry of a list", () => {
    const include = { paths: ["/blog/*", "/news/*"], pageTypes: ["article"] };
    expect(matches({ include }, "/blog/a", { date: "2026-01-01" })).toBe(true);
    expect(matches({ include }, "/news/a", { section: "news" })).toBe(true);
    expect(matches({ include }, "/blog/a")).toBe(false);
    expect(matches({ include }, "/about", { date: "2026-01-01" })).toBe(false);
  });

  it("never runs where an exclude entry matches", () => {
    const exclude = { paths: ["/checkout/*"], collections: ["Legal"] };
    expect(matches({ exclude }, "/about")).toBe(true);
    expect(matches({ exclude }, "/checkout/pay")).toBe(false);
    expect(matches({ exclude }, "/terms", { section: "legal" })).toBe(false);
    expect(matches({ include: { paths: ["/shop/*"] }, exclude }, "/shop/checkout/x")).toBe(true);
    expect(
      matches({ include: { paths: ["/shop/*"] }, exclude }, "/shop/a", { section: "Legal" })
    ).toBe(false);
  });

  it("types a page as home, article, or page, and a collection is its section", () => {
    expect(matches({ include: { pageTypes: ["home"] } }, "/")).toBe(true);
    expect(matches({ include: { pageTypes: ["home"] } }, "/index.html")).toBe(true);
    expect(matches({ include: { pageTypes: ["page"] } }, "/about")).toBe(true);
    expect(matches({ include: { pageTypes: ["page"] } }, "/", {})).toBe(false);
    expect(matches({ include: { pageTypes: ["article"] } }, "/a", { section: "news" })).toBe(true);
    expect(matches({ include: { collections: ["news"] } }, "/a", { section: " News " })).toBe(true);
    expect(matches({ include: { collections: ["news"] } }, "/a")).toBe(false);
  });
});

describe("what the build leaves out of a page", () => {
  const landing = {
    id: "landing",
    inline: "window.__landing = true",
    conditions: { include: { paths: ["/landing/*"] } }
  };

  it("lists a scoped tag on the pages it is for, and on no other", () => {
    const { page, files } = build({ customTags: [landing] });
    const on = page("landing/offer.html", PAGE);
    expect(on).toContain('<meta name="flagstage:scope" content="tags/custom-landing">');
    expect(on.indexOf("flagstage:scope")).toBeLessThan(on.indexOf("</head>"));
    expect(on.indexOf("flagstage:scope")).toBeLessThan(on.indexOf("islands.js"));
    const off = page("about.html", PAGE);
    expect(off).not.toContain("flagstage:scope");
    expect(off).toContain("islands.js");
    expect(files().get("_flagstage/islands.js")).toContain('"scoped":true');
  });

  it("keeps an unscoped tag out of the scope list, and lists several in load order", () => {
    const { page } = build({
      ga4MeasurementId: "G-ABC1234567",
      platformConditions: { ga4: { include: { pageTypes: ["home"] } } },
      customTags: [landing, { id: "everywhere", inline: "1" }]
    });
    expect(page("index.html", PAGE)).toContain('content="tags/ga4"');
    const both = build({
      platformConditions: { gtm: { include: { paths: ["/landing/*"] } } },
      gtmContainerId: "GTM-ABC1234",
      customTags: [landing]
    }).page("landing/a.html", PAGE);
    expect(both).toContain('content="tags/gtm tags/custom-landing"');
  });

  it("puts the list in the document when the page has no head to hold it, once", () => {
    const { page } = build({ customTags: [landing] });
    const out = page("landing/a.html", "<p>fragment</p>");
    expect(out.match(/flagstage:scope/g)).toHaveLength(1);
    expect(out.match(/islands\.js/g)).toHaveLength(1);
  });

  it("reads a page's collection and type from the page itself", () => {
    const { page } = build({
      customTags: [
        { id: "posts", inline: "1", conditions: { include: { pageTypes: ["article"] } } },
        { id: "news", inline: "1", conditions: { include: { collections: ["news"] } } }
      ]
    });
    const post = page(
      "news/a.html",
      '<html><head><meta property="article:section" content="News"><meta property="article:published_time" content="2026-01-02"></head><body></body></html>'
    );
    expect(post).toContain('content="tags/custom-posts tags/custom-news"');
    expect(page("about.html", PAGE)).not.toContain("flagstage:scope");
  });

  it("writes host rules for the browser, since the build does not know the visitor's host", () => {
    const manifest = (value: Record<string, unknown>) => {
      const { page, files } = build(value);
      page("index.html", PAGE);
      return JSON.parse(
        (files().get("_flagstage/islands.js") ?? "").match(
          /__flagstageIslands=(\{.*?\});\n/
        )?.[1] ?? "{}"
      ).modules;
    };
    const tagOnly = {
      customTags: [
        {
          id: "hosted",
          inline: "1",
          conditions: {
            include: { hosts: ["*.example.com"] },
            exclude: { hosts: ["shop.example.com"] }
          }
        }
      ]
    };
    expect(manifest(tagOnly)[0].hosts).toEqual([
      { out: ["localhost", "*.localhost", "app.example.net"] },
      { in: ["*.example.com"], out: ["shop.example.com"] }
    ]);
  });
});

describe("environments", () => {
  const rules = (
    value: Record<string, unknown>,
    site: { appOrigin?: string } = { appOrigin: APP }
  ) => tagModules(parse({ ga4MeasurementId: "G-ABC1234567", ...value }), site)[0]?.hosts;

  it("keeps the editor's previews, drafts, and localhost out by default", () => {
    expect(rules({})).toEqual([{ out: ["localhost", "*.localhost", "app.example.net"] }]);
    expect(rules({}, {})).toEqual([{ out: ["localhost", "*.localhost"] }]);
  });

  it("limits tags to the live hosts when they are named", () => {
    expect(rules({ liveHosts: ["WWW.Example.com", "example.com"] })).toEqual([
      {
        out: ["localhost", "*.localhost", "app.example.net"],
        in: ["www.example.com", "example.com"]
      }
    ]);
  });

  it("opts in to previews, which opens every host unless live hosts are named", () => {
    expect(rules({ runOnPreview: true })).toBeUndefined();
    expect(rules({ runOnPreview: true, liveHosts: ["www.example.com"] })).toEqual([
      { in: ["www.example.com", "localhost", "*.localhost", "app.example.net"] }
    ]);
  });

  it("applies to every tag, platform and custom", () => {
    const modules = tagModules(
      parse({ metaPixelId: "1234567890", customTags: [{ id: "a", inline: "1" }] }),
      { appOrigin: APP }
    );
    expect(modules.map((module) => module.hosts?.length)).toEqual([1, 1]);
  });
});

describe("placement", () => {
  const run = (placement: string, tag: object) => {
    const calls: string[] = [];
    const node = (name: string) => ({
      insertBefore: (script: object, first: unknown) =>
        void calls.push(`${name}:before:${String(first)}`),
      appendChild: () => void calls.push(`${name}:end`),
      firstChild: "first"
    });
    const document = {
      createElement: () => ({ setAttribute: () => undefined }),
      head: node("head"),
      body: node("body")
    };
    const [module] = tagModules(parse({ customTags: [{ id: "a", placement, ...tag }] }), {});
    vm.runInContext(
      `(${(module?.source ?? "").replace("export default", "")})()`,
      vm.createContext({ document })
    );
    return calls;
  };

  it("adds a script tag to the end of the head, the start of the body, or the end of the body", () => {
    for (const tag of [{ src: "https://c.example.com/c.js" }, { inline: "1" }]) {
      expect(run("head", tag)).toEqual(["head:end"]);
      expect(run("body-open", tag)).toEqual(["body:before:first"]);
      expect(run("body-end", tag)).toEqual(["body:end"]);
    }
  });
});

describe("custom tags that are off", () => {
  it("make no module, no scope entry, and no loader", () => {
    const tag = {
      id: "paused",
      src: "https://c.example.com/c.js",
      enabled: false,
      conditions: { include: { paths: ["/a"] } }
    };
    expect(tagModules(parse({ customTags: [tag] }))).toEqual([]);
    const { page, files } = build({ customTags: [tag] });
    expect(page("a.html", PAGE)).toBe(PAGE);
    expect(files().size).toBe(0);
  });
});

describe("the editor's field checks", () => {
  const tag = {
    id: "chat",
    src: "https://chat.example.com/w.js",
    order: 0,
    include: { paths: [], hosts: [] },
    exclude: { paths: [], hosts: [] }
  };

  it("passes a valid tag, and names each field that is not", () => {
    expect(tagIssues(tag)).toEqual({});
    expect(tagIssues({ ...tag, id: "Chat Widget" }).id).toBeDefined();
    expect(tagIssues({ ...tag, src: "http://chat.example.com/w.js" }).src).toBeDefined();
    expect(tagIssues({ ...tag, src: "" }).src).toBeDefined();
    expect(tagIssues({ ...tag, src: undefined, inline: "  " }).inline).toBeDefined();
    expect(tagIssues({ ...tag, src: undefined, inline: "x".repeat(20_001) }).inline).toBeDefined();
    expect(tagIssues({ ...tag, order: 1.5 }).order).toBeDefined();
    expect(
      tagIssues({ ...tag, include: { paths: ["pricing"], hosts: ["https://a.example"] } })
    ).toMatchObject({
      includePaths: expect.any(String),
      includeHosts: expect.any(String)
    });
    expect(tagIssues({ ...tag, exclude: { paths: ["a b"], hosts: ["a b"] } })).toMatchObject({
      excludePaths: expect.any(String),
      excludeHosts: expect.any(String)
    });
  });
});
