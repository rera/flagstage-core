import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { resolvePlugins } from "../config";
import { getPlugin } from "../registry";
import { describeSettings, settingsFromForm } from "../settings-form";
import "../index";
import { footerFrom, navigationFrom, resolveIncludes } from "./feeds-chrome";
import {
  FEED_SCHEMA_NAMES,
  activeAlerts,
  feedJsonSchema,
  type ChromeFeed,
  type FeedSchemaName
} from "./feeds-schema";
import { entryAddress } from "./feeds";

type Schema = Record<string, unknown>;

/**
 * Just enough JSON Schema to check the feeds against the schema files the
 * build publishes. A keyword it does not know fails the test, so the schema
 * cannot grow past what is being checked.
 */
function violations(schema: Schema, value: unknown, at = "$"): string[] {
  const known = new Set([
    "$schema",
    "$id",
    "title",
    "description",
    "type",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "enum",
    "const",
    "minimum",
    "maximum",
    "anyOf"
  ]);
  for (const key of Object.keys(schema)) {
    if (!known.has(key)) return [`${at}: the checker does not know "${key}"`];
  }
  if ("const" in schema && value !== schema.const) return [`${at}: expected ${schema.const}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return [`${at}: ${JSON.stringify(value)} is not one of ${schema.enum.join(", ")}`];
  }
  if (Array.isArray(schema.anyOf)) {
    const options = schema.anyOf as Schema[];
    return options.some((option) => violations(option, value, at).length === 0)
      ? []
      : [`${at}: matches none of the options`];
  }
  const type = schema.type as string | undefined;
  const is = (kind: string) =>
    kind === "array"
      ? Array.isArray(value)
      : kind === "object"
        ? typeof value === "object" && value !== null && !Array.isArray(value)
        : kind === "integer"
          ? Number.isInteger(value)
          : kind === "null"
            ? value === null
            : typeof value === kind;
  if (type && !is(type)) return [`${at}: expected ${type}`];
  const out: string[] = [];
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) out.push(`${at}: too small`);
    if (typeof schema.maximum === "number" && value > schema.maximum) out.push(`${at}: too big`);
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) =>
      out.push(...violations(schema.items as Schema, item, `${at}[${index}]`))
    );
  }
  if (type === "object") {
    const record = value as Record<string, unknown>;
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    for (const name of (schema.required as string[] | undefined) ?? []) {
      if (!(name in record)) out.push(`${at}: missing "${name}"`);
    }
    for (const [name, item] of Object.entries(record)) {
      const rule = properties[name];
      if (rule) out.push(...violations(rule, item, `${at}.${name}`));
      else if (schema.additionalProperties === false) out.push(`${at}: unexpected "${name}"`);
    }
  }
  return out;
}

function schemaFor(kind: string): FeedSchemaName {
  const name = FEED_SCHEMA_NAMES.find((candidate) => candidate === kind);
  if (!name) throw new Error(`No schema for ${kind}`);
  return name;
}

function page(title: string, extra: { date?: string; section?: string; tags?: string[] } = {}) {
  const ld = {
    "@type": "NewsArticle",
    headline: title,
    description: `About ${title}.`,
    ...(extra.date ? { datePublished: extra.date } : {}),
    ...(extra.section ? { articleSection: extra.section } : {}),
    ...(extra.tags ? { keywords: extra.tags.join(", ") } : {})
  };
  return `<!doctype html><html><head><title>${title}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><h1>${title}</h1></body></html>`;
}

const header = `<header><a href="/" class="logo">Logo</a>
<nav aria-label="Main"><ul>
<li><a href="/news">News</a></li>
<li><a href="/visit">Visit</a>
  <ul><li><a href="/visit/hours">Hours</a></li><li><a href="/visit/map">Map</a></li></ul>
</li>
<li><a href="/about" class="active" aria-current="page">About &amp; us</a></li>
</ul></nav></header>`;

const footer = `<footer><nav aria-label="Legal"><ul><li><a href="/privacy">Privacy</a></li><li><a href="/terms">Terms</a></li></ul></nav>
<h3>Follow</h3><ul><li><a href="https://social.example/club">Social</a></li></ul>
<p>Copyright 2026 Example Club</p></footer>`;

function run(
  settings: Record<string, unknown>,
  pages: Record<string, string>,
  files: Record<string, string> = {}
) {
  const pb = PluginBuild.create({
    configText: JSON.stringify({ version: 1, plugins: { feeds: { enabled: true, settings } } }),
    readFile: (path) => files[path] ?? null
  });
  if (!pb) throw new Error("expected a build");
  for (const [path, html] of Object.entries(pages)) pb.page(path, html);
  const out = new Map(pb.finish().map((file) => [file.path, String(file.body)]));
  const read = <T>(path: string): T => {
    const body = out.get(path);
    if (body === undefined) throw new Error(`${path} was not generated`);
    return JSON.parse(body) as T;
  };
  return { out, read };
}

describe("navigation and footer from an include", () => {
  it("reads nested menus, the link text and href, and ignores the active marker", () => {
    expect(navigationFrom(header)).toEqual([
      { label: "News", href: "/news" },
      {
        label: "Visit",
        href: "/visit",
        children: [
          { label: "Hours", href: "/visit/hours" },
          { label: "Map", href: "/visit/map" }
        ]
      },
      { label: "About & us", href: "/about" }
    ]);
  });

  it("takes a flat row of links when the nav has no list", () => {
    expect(
      navigationFrom('<header><nav><a href="/">Home</a><a href="/news">News</a></nav></header>')
    ).toEqual([
      { label: "Home", href: "/" },
      { label: "News", href: "/news" }
    ]);
  });

  it("ignores markup inside elements that do not render page chrome", () => {
    const hidden = [
      "<script>const example = '<nav><a href=\"/script\">Script</a></nav>';</script>",
      "<style>.example::after { content: '<nav><a href=\"/style\">Style</a></nav>'; }</style>",
      '<template><nav><a href="/template">Template</a></nav></template>',
      '<noscript><nav><a href="/noscript">No script</a></nav></noscript>'
    ].join("");
    expect(navigationFrom(`${hidden}<header><nav><a href="/real">Real</a></nav></header>`)).toEqual(
      [{ label: "Real", href: "/real" }]
    );
  });

  it("keeps a parent that is only a label, and drops placeholders and script links", () => {
    const html = `<nav><ul><li><button>Play</button><ul><li><a href="/gardening">Gardening</a></li></ul></li><li><a href="#">Soon</a></li><li><a href="javascript:void(0)">Run</a></li><li><a href="java&#10;script:alert(1)">Also run</a></li></ul></nav>`;
    expect(navigationFrom(html)).toEqual([
      { label: "Play", children: [{ label: "Gardening", href: "/gardening" }] }
    ]);
  });

  it("copes with unclosed list items", () => {
    expect(
      navigationFrom('<nav><ul><li><a href="/a">A</a><li><a href="/b">B</a></ul></nav>')
    ).toEqual([
      { label: "A", href: "/a" },
      { label: "B", href: "/b" }
    ]);
  });

  it("stops at three levels", () => {
    const html = `<nav><ul><li><a href="/1">1</a><ul><li><a href="/2">2</a><ul><li><a href="/3">3</a><ul><li><a href="/4">4</a></li></ul></li></ul></li></ul></li></ul></nav>`;
    const [top] = navigationFrom(html);
    expect(top?.children?.[0]?.children?.[0]).toEqual({ label: "3", href: "/3" });
  });

  it("reads link groups with their headings, and the text lines of a footer", () => {
    expect(footerFrom(footer)).toEqual({
      groups: [
        {
          title: "Legal",
          links: [
            { label: "Privacy", href: "/privacy" },
            { label: "Terms", href: "/terms" }
          ]
        },
        { title: "Follow", links: [{ label: "Social", href: "https://social.example/club" }] }
      ],
      text: ["Copyright 2026 Example Club"]
    });
  });

  it("keeps a footer that is bare text, and loose links as one group", () => {
    expect(footerFrom('<footer class="site-footer">Grove footer for every page.</footer>')).toEqual(
      {
        groups: [],
        text: ["Grove footer for every page."]
      }
    );
    expect(
      footerFrom(
        '<footer><a href="/privacy">Privacy</a><a href="/terms">Terms</a><p>2025</p></footer>'
      )
    ).toEqual({
      groups: [
        {
          title: "",
          links: [
            { label: "Privacy", href: "/privacy" },
            { label: "Terms", href: "/terms" }
          ]
        }
      ],
      text: ["2025"]
    });
  });

  it("uses a flat footer nav's accessible name as its group title", () => {
    expect(
      footerFrom(
        '<footer><nav aria-label="Policies"><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav></footer>'
      )
    ).toEqual({
      groups: [
        {
          title: "Policies",
          links: [
            { label: "Privacy", href: "/privacy" },
            { label: "Terms", href: "/terms" }
          ]
        }
      ],
      text: []
    });
  });

  it("fills nested includes, and refuses a path outside _inc", () => {
    const files: Record<string, string> = {
      "_inc/outer.html": 'A<!--#include virtual="/_inc/inner.html" active="/x" -->B',
      "_inc/inner.html": "inner",
      "_inc/loop.html": 'L<!--#include virtual="/_inc/loop.html" -->'
    };
    const read = (path: string) => files[path] ?? null;
    expect(resolveIncludes('<!--#include virtual="/_inc/outer.html" -->', read)).toBe("AinnerB");
    expect(resolveIncludes('<!--#include virtual="/secret.html" -->', read)).toBe("");
    expect(resolveIncludes('<!--#include virtual="/_inc/loop.html" -->', read)).toMatch(/^L+$/);
  });

  it("fills nested includes written in the syntax accepted by the site build", () => {
    const files: Record<string, string> = {
      "_inc/outer.html": "A<!--#include\n active='/x'\n virtual='/_inc/inner.html'\n-->B",
      "_inc/inner.html": "inner"
    };
    expect(
      resolveIncludes(
        '<!--#include active="/x" virtual="/_inc/outer.html" -->',
        (path) => files[path] ?? null
      )
    ).toBe("AinnerB");
  });
});

describe("entry addresses", () => {
  it("uses the first folder as the type and the rest as the id", () => {
    const at = (path: string, section = "", from: "path" | "section" = "path") =>
      entryAddress({ path, section }, from);
    expect(at("stories/01/index.html")).toEqual({ type: "stories", id: "01" });
    expect(at("news/2024/05/story.html")).toEqual({ type: "news", id: "2024/05/story" });
    expect(at("stories/index.html")).toEqual({ type: "stories", id: "index" });
    expect(at("about.html")).toEqual({ type: "pages", id: "about" });
    expect(at("index.html")).toEqual({ type: "pages", id: "index" });
    expect(at("Mixed Case/Page.html")).toEqual({ type: "mixed-case", id: "Page" });
    expect(at("a/b/c.html", "Garden News", "section")).toEqual({
      type: "garden-news",
      id: "a/b/c"
    });
    expect(at("a/b/c.html", "", "section")).toEqual({ type: "a", id: "b/c" });
  });

  it("keeps a type out of the names the feeds use themselves", () => {
    expect(entryAddress({ path: "chrome/x.html", section: "" }, "path").type).toBe(
      "chrome-content"
    );
    expect(entryAddress({ path: "schema/x.html", section: "" }, "path").type).toBe(
      "schema-content"
    );
  });
});

describe("the Feeds plugin", () => {
  it("is registered, off by default, and has a form for its settings", () => {
    const plugin = getPlugin("feeds");
    expect(plugin).toMatchObject({ id: "feeds", defaultEnabled: false });
    expect(describeSettings(plugin?.settings as never).map((field) => field.name)).toEqual([
      "header",
      "footer",
      "alerts",
      "types",
      "typeFrom",
      "pageSize"
    ]);
    const enabled = resolvePlugins({ version: 1, plugins: {} }).find(
      (item) => item.plugin.id === "feeds"
    );
    expect(enabled?.enabled).toBe(false);
  });

  it("writes chrome.json from the includes and the alerts in settings", () => {
    const { read } = run(
      {
        alerts: [
          {
            id: "weather",
            message: "Garden closed for weather",
            level: "warning",
            href: "/weather",
            startsAt: "2026-07-01",
            endsAt: "2026-07-03T12:00:00-04:00"
          },
          { id: "always", message: "Welcome" }
        ]
      },
      { "index.html": page("Home") },
      { "_inc/header.html": header, "_inc/footer.html": footer }
    );
    const chrome = read<ChromeFeed>("_content/chrome.json");
    expect(chrome.version).toBe(1);
    expect(chrome.navigation.map((item) => item.label)).toEqual(["News", "Visit", "About & us"]);
    expect(chrome.footer.text).toEqual(["Copyright 2026 Example Club"]);
    expect(chrome.alerts).toEqual([
      {
        id: "weather",
        message: "Garden closed for weather",
        level: "warning",
        href: "/weather",
        startsAt: "2026-07-01T00:00:00.000Z",
        endsAt: "2026-07-03T16:00:00.000Z"
      },
      { id: "always", message: "Welcome", level: "info" }
    ]);
    expect(activeAlerts(chrome, new Date("2026-06-30T00:00:00Z")).map((a) => a.id)).toEqual([
      "always"
    ]);
    expect(activeAlerts(chrome, new Date("2026-07-02T00:00:00Z")).map((a) => a.id)).toEqual([
      "weather",
      "always"
    ]);
    expect(activeAlerts(chrome, new Date("2026-07-03T16:00:00Z")).map((a) => a.id)).toEqual([
      "always"
    ]);
  });

  it("writes an empty chrome when the site has no header or footer include", () => {
    const { read } = run({}, { "index.html": page("Home") });
    expect(read<ChromeFeed>("_content/chrome.json")).toMatchObject({
      navigation: [],
      footer: { groups: [], text: [] },
      alerts: []
    });
  });

  it("rejects an alert that ends before it starts, and a bad date", () => {
    const schema = getPlugin("feeds")?.settings;
    expect(
      schema?.safeParse({
        alerts: [{ id: "a", message: "x", startsAt: "2026-07-02", endsAt: "2026-07-01" }]
      }).success
    ).toBe(false);
    expect(
      schema?.safeParse({ alerts: [{ id: "a", message: "x", startsAt: "soon" }] }).success
    ).toBe(false);
    expect(schema?.safeParse({ alerts: [{ id: "a b", message: "x" }] }).success).toBe(false);
    expect(
      schema?.safeParse({
        alerts: [{ id: "a", message: "x", href: "java\nscript:alert(1)" }]
      }).success
    ).toBe(false);
    expect(
      schema?.safeParse({
        alerts: [
          { id: "same", message: "First" },
          { id: "same", message: "Second" }
        ]
      }).success
    ).toBe(false);
  });

  it("only reads chrome from public include files", () => {
    const schema = getPlugin("feeds")?.settings;
    expect(schema?.safeParse({ header: "/_inc/navigation/main.html", footer: "" }).success).toBe(
      true
    );
    for (const path of [
      ".flagstage/plugins.json",
      "_templates/page.html",
      "index.html",
      "_inc/../.flagstage/plugins.json"
    ]) {
      expect(schema?.safeParse({ header: path }).success, path).toBe(false);
    }
  });

  it("writes an entry feed per page and a newest-first list per type", () => {
    const { out, read } = run(
      { pageSize: 2 },
      {
        "index.html": page("Home"),
        "stories/01/index.html": page("One", { date: "2024-01-01", tags: ["a", "b"] }),
        "stories/02/index.html": page("Two", { date: "2024-01-02", section: "News" }),
        "stories/03/index.html": page("Three", { date: "2024-01-03" }),
        "stories/undated/index.html": page("Undated"),
        "stories/index.html": page("All stories")
      }
    );
    expect(read("_content/stories/01.json")).toEqual({
      version: 1,
      kind: "entry",
      type: "stories",
      id: "01",
      path: "stories/01/index.html",
      url: "/stories/01/",
      title: "One",
      description: "About One.",
      date: "2024-01-01",
      section: "",
      tags: ["a", "b"],
      image: ""
    });
    expect(out.has("_content/stories/index.json")).toBe(true);
    expect(out.has("_content/pages/index.json")).toBe(true);

    const first = read<{ items: Array<{ id: string; feed: string }>; next: string | null }>(
      "_content/stories.json"
    );
    expect(first).toMatchObject({ page: 1, pages: 3, total: 5, pageSize: 2, prev: null });
    expect(first.items.map((item) => item.id)).toEqual(["03", "02"]);
    expect(first.items[0]?.feed).toBe("/_content/stories/03.json");
    expect(first.next).toBe("/_content/stories.page-2.json");
    const second = read<{ items: Array<{ id: string }>; prev: string; next: string }>(
      "_content/stories.page-2.json"
    );
    expect(second.items.map((item) => item.id)).toEqual(["01", "index"]);
    expect(second.prev).toBe("/_content/stories.json");
    const last = read<{ items: Array<{ id: string }>; next: string | null }>(
      "_content/stories.page-3.json"
    );
    expect(last.items.map((item) => item.id)).toEqual(["undated"]);
    expect(last.next).toBeNull();

    expect(read("_content/index.json")).toEqual({
      version: 1,
      kind: "types",
      types: [
        { type: "pages", count: 1, pages: 1, list: "/_content/pages.json" },
        { type: "stories", count: 5, pages: 3, list: "/_content/stories.json" }
      ]
    });
  });

  it("can limit the types and take the type from the section", () => {
    const pages = {
      "a/one.html": page("One", { section: "Garden News" }),
      "b/two.html": page("Two", { section: "Events" }),
      "b/three.html": page("Three")
    };
    const only = run({ types: ["events"], typeFrom: "section" }, pages);
    expect([...only.out.keys()].filter((path) => !path.includes("schema")).sort()).toEqual([
      "_content/chrome.json",
      "_content/events.json",
      "_content/events/b/two.json",
      "_content/index.json"
    ]);
    const all = run({ typeFrom: "path" }, pages);
    expect(all.out.has("_content/a/one.json")).toBe(true);
    expect(all.out.has("_content/b/three.json")).toBe(true);
  });

  it("fails clearly when two pages would share an address", () => {
    expect(() => run({}, { "a/b.html": page("B"), "a/b/index.html": page("B again") })).toThrow(
      /a\/b\.html and a\/b\/index\.html both become \/_content\/a\/b\.json/
    );
  });

  it("does not index its own output or other plugins' generated pages as entries", () => {
    const { out } = run({}, { "stories/01/index.html": page("One", { date: "2024-01-01" }) });
    expect([...out.keys()].some((path) => path.startsWith("_content/_content"))).toBe(false);
  });

  it("is the same bytes for the same site, and only the edited entry's file changes when one entry does", () => {
    const base = {
      "stories/01/index.html": page("One", { date: "2024-01-01" }),
      "stories/02/index.html": page("Two", { date: "2024-01-02" }),
      "news/a.html": page("A", { date: "2024-02-01" })
    };
    const files = { "_inc/header.html": header, "_inc/footer.html": footer };
    const before = run({}, base, files).out;
    const again = run({}, base, files).out;
    expect([...again]).toEqual([...before]);

    const after = run(
      {},
      { ...base, "stories/02/index.html": page("Two, revised", { date: "2024-01-02" }) },
      files
    ).out;
    const changed = [...after.keys()].filter((path) => after.get(path) !== before.get(path));
    expect(changed.sort()).toEqual(["_content/stories.json", "_content/stories/02.json"]);
  });

  it("changes only chrome.json when a nav item changes", () => {
    const pages = {
      "stories/01/index.html": page("One", { date: "2024-01-01" }),
      "news/a.html": page("A", { date: "2024-02-01" })
    };
    const before = run({}, pages, { "_inc/header.html": header }).out;
    const after = run({}, pages, {
      "_inc/header.html": header.replace("News</a>", "Latest news</a>")
    }).out;
    const changed = [...after.keys()].filter((path) => after.get(path) !== before.get(path));
    expect(changed).toEqual(["_content/chrome.json"]);
  });

  it("writes feeds that validate against the schemas it publishes", () => {
    const { out, read } = run(
      { pageSize: 2, alerts: [{ id: "a", message: "Hi", href: "/x", startsAt: "2026-07-01" }] },
      {
        "index.html": page("Home"),
        "stories/01/index.html": page("One", { date: "2024-01-01", tags: ["a"] }),
        "stories/02/index.html": page("Two"),
        "stories/03/index.html": page("Three")
      },
      { "_inc/header.html": header, "_inc/footer.html": footer }
    );
    for (const name of FEED_SCHEMA_NAMES) {
      expect(read(`_content/schema/${name}.schema.json`)).toEqual(feedJsonSchema(name));
    }
    let checked = 0;
    for (const [path, body] of out) {
      if (!path.startsWith("_content/") || path.startsWith("_content/schema/")) continue;
      const value = JSON.parse(body) as { kind: string };
      expect(violations(feedJsonSchema(schemaFor(value.kind)), value), path).toEqual([]);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(6);
  });

  it("makes the schemas reject a feed that is wrong", () => {
    const entry = feedJsonSchema("entry");
    const good = {
      version: 1,
      kind: "entry",
      type: "t",
      id: "i",
      path: "t/i.html",
      url: "/t/i",
      title: "",
      description: "",
      date: "",
      section: "",
      tags: [],
      image: ""
    };
    expect(violations(entry, good)).toEqual([]);
    expect(violations(entry, { ...good, version: 2 })).not.toEqual([]);
    expect(violations(entry, { ...good, extra: true })).not.toEqual([]);
    expect(violations(entry, { ...good, tags: "a" })).not.toEqual([]);
    expect(violations(feedJsonSchema("chrome"), { version: 1, kind: "chrome" })).not.toEqual([]);
  });

  it("round-trips its settings through the admin form", () => {
    const schema = getPlugin("feeds")?.settings;
    expect(schema).toBeDefined();
    const form = new FormData();
    form.set("setting:header", "_inc/top.html");
    form.set("setting:typeFrom", "section");
    form.set("setting:pageSize", "20");
    form.set("setting:types", "stories\nnews");
    form.set("setting:alerts", JSON.stringify([{ id: "a", message: "Hi", level: "info" }]));
    const raw = settingsFromForm(describeSettings(schema as never), form);
    expect(schema?.parse(raw)).toMatchObject({
      header: "_inc/top.html",
      typeFrom: "section",
      pageSize: 20,
      types: ["stories", "news"],
      alerts: [{ id: "a", message: "Hi", level: "info" }]
    });
  });
});
