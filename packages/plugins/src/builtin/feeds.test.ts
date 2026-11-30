import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { resolvePlugins } from "../config";
import { getPlugin } from "../registry";
import { describeSettings, settingsFromForm } from "../settings-form";
import "../index";
import { FEED_SCHEMA_NAMES, feedJsonSchema, type FeedSchemaName } from "./feeds-schema";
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

  it("keeps a type out of the names the feeds and the core alerts file use", () => {
    expect(entryAddress({ path: "chrome/x.html", section: "" }, "path").type).toBe(
      "chrome-content"
    );
    expect(entryAddress({ path: "alerts/x.html", section: "" }, "path").type).toBe(
      "alerts-content"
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
      "types",
      "typeFrom",
      "pageSize"
    ]);
    const enabled = resolvePlugins({ version: 1, plugins: {} }).find(
      (item) => item.plugin.id === "feeds"
    );
    expect(enabled?.enabled).toBe(false);
  });

  it("does not write chrome.json or take the header, footer, and alerts settings any more", () => {
    const { out } = run({}, { "index.html": page("Home") });
    expect([...out.keys()].some((path) => path.includes("chrome"))).toBe(false);
    expect(out.has("_content/schema/chrome.schema.json")).toBe(false);
    expect([...FEED_SCHEMA_NAMES]).toEqual(["entry", "list", "types"]);
  });

  it("still loads settings saved with the removed keys, and drops them", () => {
    const schema = getPlugin("feeds")?.settings;
    const parsed = schema?.parse({
      header: "_inc/top.html",
      footer: "",
      alerts: [{ id: "weather", message: "Garden closed", level: "warning" }],
      pageSize: 20
    });
    expect(parsed).toEqual({ types: [], typeFrom: "path", pageSize: 20 });
    expect(
      schema?.safeParse({ header: "/not/an/include", alerts: [{ id: "a b" }], footer: 7 }).success
    ).toBe(true);
  });

  it("builds a site whose saved Feeds entry still has the old keys", () => {
    const { out } = run(
      {
        header: "_inc/header.html",
        footer: "_inc/footer.html",
        alerts: [{ id: "weather", message: "Garden closed" }]
      },
      { "stories/01/index.html": page("One", { date: "2024-01-01" }) }
    );
    expect(out.has("_content/stories/01.json")).toBe(true);
    expect(out.has("_content/chrome.json")).toBe(false);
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
    const before = run({}, base).out;
    const again = run({}, base).out;
    expect([...again]).toEqual([...before]);

    const after = run(
      {},
      { ...base, "stories/02/index.html": page("Two, revised", { date: "2024-01-02" }) }
    ).out;
    const changed = [...after.keys()].filter((path) => after.get(path) !== before.get(path));
    expect(changed.sort()).toEqual(["_content/stories.json", "_content/stories/02.json"]);
  });

  it("writes feeds that validate against the schemas it publishes", () => {
    const { out, read } = run(
      { pageSize: 2 },
      {
        "index.html": page("Home"),
        "stories/01/index.html": page("One", { date: "2024-01-01", tags: ["a"] }),
        "stories/02/index.html": page("Two"),
        "stories/03/index.html": page("Three")
      }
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
  });

  it("round-trips its settings through the admin form", () => {
    const schema = getPlugin("feeds")?.settings;
    expect(schema).toBeDefined();
    const form = new FormData();
    form.set("setting:typeFrom", "section");
    form.set("setting:pageSize", "20");
    form.set("setting:types", "stories\nnews");
    const raw = settingsFromForm(describeSettings(schema as never), form);
    expect(schema?.parse(raw)).toMatchObject({
      typeFrom: "section",
      pageSize: 20,
      types: ["stories", "news"]
    });
  });
});
