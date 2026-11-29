import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  redirectsPlugin,
  resolveEdge,
  type EdgeRule,
  type HookContext,
  type SiteIndex
} from "@flagstage/plugins";

import { planEdgeKeys } from "./edge";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const source = readFileSync(join(root, "infra/cloudfront/viewer-request.js"), "utf8");

type Result = {
  statusCode?: number;
  headers?: { location?: { value: string } };
  uri?: string;
};

const entries = new Map<string, string>();

function loadHandler() {
  (globalThis as { __redirectCf?: unknown }).__redirectCf = {
    kvs() {
      return {
        async get(key: string) {
          if (!entries.has(key)) throw new Error("missing");
          return entries.get(key);
        }
      };
    }
  };
  const runner = new Function(
    `${source.replace('import cf from "cloudfront";', "var cf = globalThis.__redirectCf;")}\nreturn handler;`
  ) as () => (event: unknown) => Promise<Result>;
  return runner();
}

const handler = loadHandler();

function send(uri: string, search = "") {
  const querystring: Record<string, { value: string; multiValue?: Array<{ value: string }> }> = {};
  for (const [name, value] of new URLSearchParams(search)) {
    const known = querystring[name];
    if (known) {
      known.multiValue ??= [{ value: known.value }];
      known.multiValue.push({ value });
    } else {
      querystring[name] = { value };
    }
  }
  return handler({
    request: { headers: { host: { value: "www.example.com" } }, uri, querystring }
  });
}

function edgeFor(lines: string[], keepQuery: boolean): EdgeRule[] {
  const settings = redirectsPlugin.settings.parse({ rules: lines, keepQuery });
  const context = { settings, site: {} } as HookContext<unknown>;
  const edge = redirectsPlugin.hooks.edge;
  if (!edge) throw new Error("The redirects plugin has no edge hook.");
  return edge({ ...context, index: { pages: [] } as SiteIndex, readFile: () => null });
}

function publish(rules: EdgeRule[]) {
  entries.clear();
  entries.set("www.example.com", "live/www/");
  for (const [key, value] of planEdgeKeys(["www.example.com"], rules)) entries.set(key, value);
}

const lines = [
  "/old/* /new/$1",
  "/old/news/* /press/$1 302",
  "/docs/* https://docs.example.org/guide/$1 308",
  "/about-us /watch",
  "/shop /store 307"
];

const requests: Array<[string, string]> = [
  ["/old/a", ""],
  ["/old/a/b/c", "x=1&y=2"],
  ["/old/", "utm=a"],
  ["/old", ""],
  ["/old/news/today", ""],
  ["/old/news/today", "page=2"],
  ["/old/newsroom", ""],
  ["/docs/intro", "v=2"],
  ["/docs/a/b", ""],
  ["/about-us", "ref=nav"],
  ["/shop", "a=1&b=2"],
  ["/old/%2F%2Fevil.example.net", ""],
  ["/old/x%20y", ""],
  ["/other", "x=1"]
];

describe("viewer-request wildcard redirects", () => {
  describe.each([true, false])("with keepQuery %s", (keepQuery) => {
    const rules = edgeFor(lines, keepQuery);

    it.each(requests)("answers %s?%s as resolveEdge does", async (path, search) => {
      publish(rules);
      const result = await send(path, search);
      const action = resolveEdge(rules, path, new URLSearchParams(search));
      if (action?.type === "redirect") {
        expect(result.statusCode).toBe(action.status);
        expect(result.headers?.location?.value).toBe(action.to);
      } else {
        expect(result.statusCode).toBeUndefined();
        expect(result.uri).toMatch(/^\/live\/www\//);
      }
    });
  });

  it("sends the rest of the path to the target and the query string along when asked", async () => {
    publish(edgeFor(lines, true));
    const result = await send("/old/a/b", "x=1&y=2");
    expect(result.statusCode).toBe(301);
    expect(result.headers?.location?.value).toBe("/new/a/b?x=1&y=2");
    const exact = await send("/shop", "a=1");
    expect(exact.statusCode).toBe(307);
    expect(exact.headers?.location?.value).toBe("/store?a=1");
  });

  it("drops the query string when keepQuery is off", async () => {
    publish(edgeFor(lines, false));
    const result = await send("/old/a", "x=1");
    expect(result.headers?.location?.value).toBe("/new/a");
    const exact = await send("/about-us", "x=1");
    expect(exact.headers?.location?.value).toBe("/watch");
  });

  it("applies the pattern with the longer fixed start first", async () => {
    publish(edgeFor(lines, false));
    const specific = await send("/old/news/today");
    expect(specific.statusCode).toBe(302);
    expect(specific.headers?.location?.value).toBe("/press/today");
  });

  it("sends a wildcard to an absolute address on a fixed host", async () => {
    publish(edgeFor(lines, false));
    const result = await send("/docs/a/b");
    expect(result.statusCode).toBe(308);
    expect(result.headers?.location?.value).toBe("https://docs.example.org/guide/a/b");
  });

  it("never lets a captured path turn into another host", async () => {
    publish(edgeFor(["/old/* /$1"], false));
    for (const path of ["/old//evil.example.net", "/old/%2Fevil.example.net", "/old/\\evil"]) {
      const result = await send(path);
      const location = result.headers?.location?.value ?? "";
      expect(location, path).not.toMatch(/^[/\\]{2}/);
    }
  });

  it("matches a pattern however deep the path under it goes", async () => {
    const deep = "/a/b/c/d/e/f/g/h/i";
    for (const rules of [["/* https://new.example.org/$1"], ["/old/* /new/$1"]]) {
      const edge = edgeFor(rules, false);
      publish(edge);
      const path = rules[0]?.startsWith("/old/") ? `/old${deep}` : deep;
      const action = resolveEdge(edge, path, new URLSearchParams());
      const result = await send(path);
      expect(action?.type).toBe("redirect");
      expect(result.headers?.location?.value).toBe(action?.type === "redirect" ? action.to : "");
    }
  });

  it("serves the file when no pattern covers the path", async () => {
    publish(edgeFor(lines, true));
    const result = await send("/other/page", "x=1");
    expect(result.statusCode).toBeUndefined();
    expect(result.uri).toBe("/live/www/other/page/index.html");
  });
});
