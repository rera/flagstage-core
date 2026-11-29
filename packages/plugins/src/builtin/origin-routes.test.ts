import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { EDGE_FILE, parseEdgeRules, resolveEdge, resolveOrigin } from "../edge";
import { getPlugin } from "../registry";
import "../index";

function edgeFor(settings: Record<string, unknown>) {
  const build = PluginBuild.create({
    configText: JSON.stringify({
      version: 1,
      plugins: { "origin-routes": { enabled: true, settings } }
    }),
    readFile: () => null
  });
  const file = build?.finish().find((entry) => entry.path === EDGE_FILE);
  return file ? parseEdgeRules(String(file.body)) : [];
}

describe("origin routes plugin", () => {
  it("is off until a site turns it on, and has no routes by default", () => {
    const plugin = getPlugin("origin-routes");
    expect(plugin?.defaultEnabled).toBe(false);
    expect(plugin?.settings.parse({})).toEqual({ routes: [] });
  });

  it("writes each route as an edge rule, in order, with the origin normalized", () => {
    const rules = edgeFor({
      routes: [
        { path: "/app/*", origin: "https://App.Example.com/" },
        { path: "/login", origin: "https://auth.example.com:8443" }
      ]
    });
    expect(rules).toEqual([
      { kind: "origin", path: "/app/*", origin: "https://app.example.com" },
      { kind: "origin", path: "/login", origin: "https://auth.example.com:8443" }
    ]);
    expect(resolveOrigin(rules, "/app/dashboard")?.origin).toBe("https://app.example.com");
    expect(resolveOrigin(rules, "/login")?.origin).toBe("https://auth.example.com:8443");
    expect(resolveOrigin(rules, "/news")).toBeNull();
    expect(resolveEdge(rules, "/app/dashboard", new URLSearchParams())).toBeNull();
  });

  it("leaves a route that is off in the list and out of the edge rules", () => {
    const rules = edgeFor({
      routes: [
        { path: "/app/*", origin: "https://app.example.com", enabled: false },
        { path: "/login", origin: "https://auth.example.com" }
      ]
    });
    expect(rules).toEqual([{ kind: "origin", path: "/login", origin: "https://auth.example.com" }]);
    expect(
      getPlugin("origin-routes")?.settings.parse({
        routes: [{ path: "/app/*", origin: "https://app.example.com" }]
      })
    ).toEqual({ routes: [{ path: "/app/*", origin: "https://app.example.com", enabled: true }] });
  });

  it("writes nothing when there are no routes", () => {
    expect(edgeFor({ routes: [] })).toEqual([]);
  });

  it("rejects a route that could take over the host or point somewhere unsafe", () => {
    const schema = getPlugin("origin-routes")?.settings;
    const parse = (path: string, origin: string) =>
      schema?.safeParse({ routes: [{ path, origin }] }).success;
    expect(parse("/app/*", "https://app.example.com")).toBe(true);
    expect(parse("/*", "https://app.example.com")).toBe(false);
    expect(parse("/", "https://app.example.com")).toBe(false);
    expect(parse("app", "https://app.example.com")).toBe(false);
    expect(parse("/a/../b", "https://app.example.com")).toBe(false);
    expect(parse("/app/*", "https://app.example.com/base")).toBe(false);
    expect(parse("/app/*", "https://user:pw@app.example.com")).toBe(false);
    expect(parse("/app/*", "http://app.example.com")).toBe(false);
    expect(parse("/app/*", "https://10.0.0.1")).toBe(false);
    expect(parse("/app/*", "ftp://app.example.com")).toBe(false);
    expect(parse("/app/*", "http://127.0.0.1:4010")).toBe(true);
  });
});
