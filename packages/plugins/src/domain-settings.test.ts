import { describe, expect, it } from "vitest";

import {
  MAX_ORIGIN_ROUTES,
  addRedirect,
  addRedirects,
  addRoute,
  readRoutes,
  redirectChanges,
  redirectRows,
  removeRedirect,
  removeRoute,
  replaceRedirect,
  routeChanges,
  summarizeDomains,
  setRouteEnabled,
  updateRoute,
  withRoutes,
  type OriginRoute
} from "./domain-settings";

const app: OriginRoute = { path: "/app/*", origin: "https://app.example.com", enabled: true };
const api: OriginRoute = { path: "/api/*", origin: "https://api.example.com", enabled: true };

describe("origin routes", () => {
  it("reads routes from raw settings and skips entries that are not routes", () => {
    expect(
      readRoutes({
        routes: [
          { path: "/app/*", origin: "https://app.example.com" },
          { path: "/off", origin: "https://off.example.com", enabled: false },
          { path: 4 },
          "nope"
        ],
        other: true
      })
    ).toEqual([app, { path: "/off", origin: "https://off.example.com", enabled: false }]);
    expect(readRoutes(undefined)).toEqual([]);
    expect(readRoutes({ routes: "x" })).toEqual([]);
  });

  it("writes routes back with only a route that is off carrying its flag, and keeps other settings", () => {
    expect(withRoutes({ keep: 1 }, [app, { ...api, enabled: false }])).toEqual({
      keep: 1,
      routes: [
        { path: "/app/*", origin: "https://app.example.com" },
        { path: "/api/*", origin: "https://api.example.com", enabled: false }
      ]
    });
  });

  it("adds a route with its origin normalized, and refuses a bad, repeated, or surplus one", () => {
    expect(addRoute([], { path: " /app/* ", origin: "https://App.Example.com/" })).toEqual([app]);
    expect(addRoute([app], { path: "/app/*", origin: "https://other.example.com" })).toMatch(
      /already has a route/
    );
    expect(addRoute([], { path: "/*", origin: "https://app.example.com" })).toMatch(/exact path/);
    expect(addRoute([], { path: "/app", origin: "https://10.0.0.1" })).toMatch(/address such as/);
    const full = Array.from({ length: MAX_ORIGIN_ROUTES }, (_, i) => ({
      ...app,
      path: `/p${i}/*`
    }));
    expect(addRoute(full, { path: "/more/*", origin: "https://app.example.com" })).toMatch(
      /16 routes/
    );
  });

  it("edits a route in place and keeps whether it is on", () => {
    const off = { ...api, enabled: false };
    expect(
      updateRoute([app, off], "/api/*", { path: "/v2/*", origin: "https://api.example.com" })
    ).toEqual([app, { ...off, path: "/v2/*" }]);
    expect(updateRoute([app, api], "/api/*", { path: "/app/*", origin: api.origin })).toMatch(
      /already has a route/
    );
    expect(updateRoute([app], "/gone/*", { path: "/x/*", origin: app.origin })).toMatch(
      /no longer a route/
    );
  });

  it("turns a route off and on, and deletes it", () => {
    expect(setRouteEnabled([app, api], "/app/*", false)).toEqual([{ ...app, enabled: false }, api]);
    expect(setRouteEnabled([app], "/nope", false)).toMatch(/no longer a route/);
    expect(removeRoute([app, api], "/app/*")).toEqual([api]);
    expect(removeRoute([app], "/nope")).toMatch(/no longer a route/);
  });

  it("marks a route pending until the live site has it as it is", () => {
    const changes = routeChanges(
      [
        app,
        { ...api, enabled: false },
        { path: "/new", origin: "https://n.example.com", enabled: true }
      ],
      [app, api, { path: "/old", origin: "https://o.example.com", enabled: true }]
    );
    expect(changes.rows.map((row) => [row.path, row.state])).toEqual([
      ["/app/*", "applied"],
      ["/api/*", "pending"],
      ["/new", "pending"]
    ]);
    expect(changes.removed.map((route) => route.path)).toEqual(["/old"]);
  });

  it("treats every route as pending when the site is not live", () => {
    const changes = routeChanges([app], null);
    expect(changes.rows[0]?.state).toBe("pending");
    expect(changes.removed).toEqual([]);
  });
});

describe("redirects", () => {
  const lines = ["# imported", "/old /new", "/news/* /press/$1 302"];

  it("lists rules, with comments kept out of the rows", () => {
    expect(redirectRows(lines).map((row) => row.line)).toEqual([
      "/old /new",
      "/news/* /press/$1 302"
    ]);
  });

  it("adds a rule after the lines already there and keeps the comments", () => {
    expect(addRedirect(lines, { from: "/a", to: "/b", status: 301 })).toEqual([...lines, "/a /b"]);
    expect(addRedirect(lines, { from: "/old/", to: "/x", status: 301 })).toMatch(/already has/);
    expect(addRedirect(["/b /a"], { from: "/a", to: "/b", status: 301 })).toMatch(/loop/);
    expect(addRedirect([], { from: "a", to: "/b", status: 301 })).toMatch(/Start it with a slash/);
  });

  it("refuses a wildcard that fills in a host, on every host", () => {
    expect(addRedirect([], { from: "/go/*", to: "https://$1", status: 301 })).toMatch(
      /cannot fill in the host/
    );
    expect(addRedirect([], { from: "/go/*", to: "https://example.org/$1", status: 301 })).toEqual([
      "/go/* https://example.org/$1"
    ]);
  });

  it("refuses what the CloudFront host cannot apply only when asked to", () => {
    const edge = { edge: true };
    for (const input of [
      { from: "/a/*/b", to: "/c/$1", status: 301 },
      { from: "/?p=3", to: "/c", status: 301 },
      { from: "/gone", to: "", status: 410 }
    ]) {
      expect(addRedirect([], input)).toEqual(expect.any(Array));
      expect(addRedirect([], input, edge)).toEqual(expect.any(String));
    }
    expect(addRedirect([], { from: "/old/*", to: "/new/$1", status: 301 }, edge)).toEqual([
      "/old/* /new/$1"
    ]);
  });

  it("replaces and removes one line, and says when the list changed under the edit", () => {
    expect(replaceRedirect(lines, "/old /new", { from: "/old", to: "/next", status: 308 })).toEqual(
      ["# imported", "/old /next 308", "/news/* /press/$1 302"]
    );
    expect(replaceRedirect(lines, "/old /new", { from: "/news/*", to: "/x", status: 301 })).toMatch(
      /already has a redirect/
    );
    expect(replaceRedirect(lines, "/missing /x", { from: "/a", to: "/b", status: 301 })).toMatch(
      /changed/
    );
    expect(removeRedirect(lines, "/old /new")).toEqual(["# imported", "/news/* /press/$1 302"]);
    expect(removeRedirect(lines, "/missing /x")).toMatch(/changed/);
  });

  it("adds a pasted map, and stops on a line that does not parse", () => {
    expect(addRedirects(["/keep /here"], ["/a /b", "/c,/d,302"])).toEqual([
      "/keep /here",
      "/a /b",
      "/c /d 302"
    ]);
    expect(addRedirects([], ["/a /b", "nonsense"])).toMatch(/^Line 2:/);
    expect(addRedirects([], ["# only a comment"])).toMatch(/at least one/);
    expect(addRedirects([], ["/a/*/b /c"], { edge: true })).toMatch(/CloudFront/);
  });

  it("marks a rule pending until the live site has it as it is", () => {
    const changes = redirectChanges(
      ["/old /new", "/news/* /press/$1 308", "/added /y"],
      ["/old /new", "/news/* /press/$1 302", "/dropped /z"]
    );
    expect(changes.rows.map((row) => [row.rule.from, row.state])).toEqual([
      ["/old", "applied"],
      ["/news/*", "pending"],
      ["/added", "pending"]
    ]);
    expect(changes.removed).toBe(2);
    expect(redirectChanges(["/a /b"], null).rows[0]?.state).toBe("pending");
  });
});

describe("summarizeDomains", () => {
  const file = (plugins: Record<string, unknown>) => ({ version: 1 as const, plugins }) as never;
  const routesEntry = (routes: unknown[], enabled = true) => ({ enabled, settings: { routes } });
  const redirectsEntry = (
    rules: string[],
    extra: Record<string, unknown> = {},
    enabled = true
  ) => ({
    enabled,
    settings: { rules, ...extra }
  });

  it("has nothing pending when the draft matches the live site", () => {
    const same = file({
      "origin-routes": routesEntry([{ path: "/app/*", origin: "https://app.example.com" }]),
      redirects: redirectsEntry(["/a /b"])
    });
    const summary = summarizeDomains(same, same);
    expect(summary.routes.pending).toBe(false);
    expect(summary.redirects.pending).toBe(false);
  });

  it("is pending for an added or dropped route and rule, or a changed option", () => {
    const live = file({
      "origin-routes": routesEntry([{ path: "/app/*", origin: "https://app.example.com" }]),
      redirects: redirectsEntry(["/a /b"])
    });
    const draft = file({
      "origin-routes": routesEntry([]),
      redirects: redirectsEntry(["/a /b"], { keepQuery: false })
    });
    const summary = summarizeDomains(draft, live);
    expect(summary.routes.pending).toBe(true);
    expect(summary.routes.removed).toHaveLength(1);
    expect(summary.redirects.pending).toBe(true);
    expect(summary.redirects.optionsPending).toBe(true);
    expect(summary.redirects.options).toEqual({
      keepQuery: false,
      slugChanges: true,
      errorPages: true
    });
  });

  it("is pending for everything while the site is not live", () => {
    const draft = file({
      "origin-routes": routesEntry([{ path: "/app/*", origin: "https://app.example.com" }]),
      redirects: redirectsEntry(["/a /b"])
    });
    const summary = summarizeDomains(draft, null);
    expect(summary.routes.pending).toBe(true);
    expect(summary.redirects.pending).toBe(true);
    expect(summarizeDomains(file({}), null).routes.pending).toBe(false);
  });

  it("notes rules that are saved but switched off, which apply nothing", () => {
    const entry = (enabled: boolean) =>
      file({
        "origin-routes": routesEntry(
          [{ path: "/app/*", origin: "https://app.example.com" }],
          enabled
        ),
        redirects: redirectsEntry(["/a /b"], {}, enabled)
      });
    const off = summarizeDomains(entry(false), entry(false));
    expect(off.routes.switchedOff).toBe(true);
    expect(off.redirects.switchedOff).toBe(true);
    expect(off.routes.pending).toBe(false);
    expect(summarizeDomains(entry(false), entry(true)).routes.pending).toBe(true);
    expect(summarizeDomains(entry(true), entry(true)).routes.switchedOff).toBe(false);
  });

  it("treats an entry without enabled as off, since neither plugin is on by default", () => {
    const unset = file({
      "origin-routes": {
        settings: { routes: [{ path: "/app/*", origin: "https://app.example.com" }] }
      },
      redirects: { settings: { rules: ["/a /b"] } }
    });
    const summary = summarizeDomains(unset, unset);
    expect(summary.routes.switchedOff).toBe(true);
    expect(summary.redirects.switchedOff).toBe(true);
    expect(summary.routes.pending).toBe(false);
    const on = file({
      "origin-routes": routesEntry([{ path: "/app/*", origin: "https://app.example.com" }]),
      redirects: redirectsEntry(["/a /b"])
    });
    const turnedOn = summarizeDomains(on, unset);
    expect(turnedOn.routes.rows[0]?.state).toBe("pending");
    expect(turnedOn.redirects.rows[0]?.state).toBe("pending");
  });
});
