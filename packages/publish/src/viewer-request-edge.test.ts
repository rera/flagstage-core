import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { resolveEdge, resolveOrigin, type EdgeRule } from "@flagstage/plugins";

import { planEdgeKeys } from "./edge";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const source = readFileSync(join(root, "infra/cloudfront/viewer-request.js"), "utf8");
const template = readFileSync(join(root, "infra/cloudformation/template.yaml"), "utf8");

type Result = {
  statusCode?: number;
  headers?: { location?: { value: string } };
  uri?: string;
};

const entries = new Map<string, string>();
const origins: Array<Record<string, unknown>> = [];

/** The function code the template embeds for the CloudFront function with this name. */
function embedded(name: string): string {
  const from = template.indexOf(`Name: !Sub "\${Name}-${name}"`);
  const code = template.indexOf("FunctionCode: |", from);
  const body: string[] = [];
  for (const line of template.slice(code).split("\n").slice(1)) {
    if (line.startsWith("          ")) body.push(line.slice(10));
    else if (line === "") body.push("");
    else break;
  }
  return `${body.join("\n").trimEnd()}\n`;
}

function loadHandler(code: string) {
  (globalThis as { __edgeCf?: unknown }).__edgeCf = {
    kvs() {
      return {
        async get(key: string) {
          if (!entries.has(key)) throw new Error("missing");
          return entries.get(key);
        }
      };
    },
    updateRequestOrigin(update: Record<string, unknown>) {
      origins.push(update);
    }
  };
  const runner = new Function(
    `${code.replace('import cf from "cloudfront";', "var cf = globalThis.__edgeCf;")}\nreturn handler;`
  ) as () => (event: unknown) => Promise<Result>;
  return runner();
}

const handler = loadHandler(embedded("origin-route"));

function send(host: string, uri: string, search = "") {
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
  return handler({ request: { headers: { host: { value: host } }, uri, querystring } });
}

function publish(hostRules: Record<string, EdgeRule[]>) {
  entries.clear();
  origins.length = 0;
  for (const [host, rules] of Object.entries(hostRules)) {
    entries.set(host, `live/${host}/`);
    for (const [key, value] of planEdgeKeys([host], rules)) entries.set(key, value);
  }
}

const rules: EdgeRule[] = [
  { kind: "redirect", from: "/old", to: "/new", status: 302 },
  { kind: "redirect", from: "/gone", to: "https://elsewhere.example.com/", status: 308 },
  { kind: "rewrite", from: "/shop", to: "/store/index.html" },
  {
    kind: "query-rewrite",
    path: "/stories/all",
    param: "offset",
    mode: "offset",
    size: 12,
    to: "/stories/all/page/{n}/"
  },
  { kind: "query-rewrite", path: "/blog", param: "page", mode: "page", to: "/blog/page/{n}/" }
];

describe("viewer-request plugin edge rules", () => {
  const requests: Array<[string, string]> = [
    ["/old", ""],
    ["/old/", ""],
    ["/gone", ""],
    ["/shop", ""],
    ["/stories/all", ""],
    ["/stories/all", "offset=0"],
    ["/stories/all", "offset=12"],
    ["/stories/all/", "offset=24"],
    ["/stories/all", "offset=24&view=grid"],
    ["/stories/all", "offset=13&view=grid"],
    ["/stories/all", "view=grid&offset=12"],
    ["/stories/all", "offset=3"],
    ["/stories/all", "offset=abc"],
    ["/blog", "page=1"],
    ["/blog", "page=4"],
    ["/about", "offset=24"]
  ];

  it.each(requests)("answers %s?%s as resolveEdge does", async (path, search) => {
    publish({ "www.example.com": rules });
    const result = await send("www.example.com", path, search);
    const action = resolveEdge(rules, path, new URLSearchParams(search));
    if (action?.type === "redirect") {
      expect(result.statusCode).toBe(action.status);
      expect(result.headers?.location?.value).toBe(action.to);
    } else if (action?.type === "rewrite") {
      expect(result.statusCode).toBeUndefined();
      const to = action.path;
      const expected = to.endsWith("/") ? `${to}index.html` : to;
      expect(result.uri).toBe(`/live/www.example.com${expected}`);
    } else {
      expect(result.statusCode).toBeUndefined();
      expect(result.uri).toMatch(/^\/live\/www\.example\.com\//);
      expect(result.uri).not.toContain("/page/");
    }
  });

  it("serves numbered files for query-string URLs on a live host, not only in preview", async () => {
    publish({ "www.example.com": rules });
    expect((await send("www.example.com", "/stories/all", "offset=24")).uri).toBe(
      "/live/www.example.com/stories/all/page/3/index.html"
    );
    expect((await send("www.example.com", "/stories/all", "offset=0")).uri).toBe(
      "/live/www.example.com/stories/all/index.html"
    );
  });

  it("does not apply one site's rules to another site on the same distribution", async () => {
    publish({
      "www.example.com": rules,
      "other.example.com": [{ kind: "origin", path: "/app/*", origin: "https://app.example.com" }]
    });
    const other = await send("other.example.com", "/stories/all", "offset=24");
    expect(other.statusCode).toBeUndefined();
    expect(other.uri).toBe("/live/other.example.com/stories/all/index.html");
    const www = await send("www.example.com", "/app/dashboard");
    expect(www.uri).toBe("/live/www.example.com/app/dashboard/index.html");
    expect(origins).toEqual([]);
  });

  it("leaves a host with no edge rules exactly as before", async () => {
    entries.clear();
    entries.set("plain.example.com", "live/plain/");
    expect((await send("plain.example.com", "/stories/all", "offset=24")).uri).toBe(
      "/live/plain/stories/all/index.html"
    );
  });
});

describe("viewer-request origin routes", () => {
  const routed: EdgeRule[] = [
    { kind: "origin", path: "/app/admin", origin: "https://admin.example.com" },
    { kind: "origin", path: "/app/*", origin: "https://app.example.com:8443" },
    { kind: "redirect", from: "/app/old", to: "/elsewhere" },
    { kind: "rewrite", from: "/app/page", to: "/other.html" }
  ];

  it("sends a matching path to the origin and leaves the request as it came", async () => {
    publish({ "www.example.com": routed });
    const request = { headers: { host: { value: "www.example.com" } }, uri: "/app/dashboard/x" };
    const result = (await handler({
      request: { ...request, querystring: { tab: { value: "2" } } }
    })) as { uri: string; querystring: unknown };
    expect(result.uri).toBe("/app/dashboard/x");
    expect(result.querystring).toEqual({ tab: { value: "2" } });
    expect(origins).toEqual([
      {
        domainName: "app.example.com",
        originAccessControlConfig: { enabled: false },
        customOriginConfig: { port: 8443, protocol: "https", sslProtocols: ["TLSv1.2"] }
      }
    ]);
  });

  it("uses the first matching route, and matches the plugin's resolver", async () => {
    publish({ "www.example.com": routed });
    for (const path of ["/app/admin", "/app/admin/x", "/app/", "/app", "/apple", "/news", "/"]) {
      origins.length = 0;
      const result = await send("www.example.com", path);
      const expected = resolveOrigin(routed, path);
      if (expected) {
        expect(result.statusCode).toBeUndefined();
        expect(result.uri).toBe(path);
        expect(origins[0]?.domainName).toBe(new URL(expected.origin).hostname);
      } else {
        expect(origins).toEqual([]);
        expect(result.uri).toMatch(/^\/live\/www\.example\.com\//);
      }
    }
  });

  it("matches routes on the path as sent, as CloudFront path patterns and dev:sites do", async () => {
    publish({ "www.example.com": routed });
    const encoded = "/%61pp/dashboard";
    expect(resolveOrigin(routed, encoded)).toBeNull();
    const result = await send("www.example.com", encoded);
    expect(origins).toEqual([]);
    expect(result.uri).toBe("/live/www.example.com/app/dashboard/index.html");
  });

  it("takes precedence over redirects and rewrites for the same path", async () => {
    publish({ "www.example.com": routed });
    const redirected = await send("www.example.com", "/app/old");
    expect(redirected.statusCode).toBeUndefined();
    expect(redirected.uri).toBe("/app/old");
    const rewritten = await send("www.example.com", "/app/page");
    expect(rewritten.uri).toBe("/app/page");
  });

  it("never switches origin on the cached default behavior, so a route cannot fill another site's cache key", async () => {
    const cached = loadHandler(embedded("viewer-request"));
    publish({
      "a.example.com": [
        { kind: "origin", path: "/live/*", origin: "https://elsewhere.example.net" }
      ],
      "b.example.com": []
    });
    const request = {
      headers: { host: { value: "a.example.com" } },
      uri: "/live/b-site/index.html"
    };
    const result = await cached({ request: { ...request, querystring: {} } });
    expect(origins).toEqual([]);
    expect(result.uri).toBe("/live/a.example.com/live/b-site/index.html");
  });

  it("serves a path the routes do not cover from the site", async () => {
    publish({ "www.example.com": routed });
    expect((await send("www.example.com", "/news/")).uri).toBe(
      "/live/www.example.com/news/index.html"
    );
  });
});

describe("the stack", () => {
  it("keeps the function inside the CloudFront Functions size limit", () => {
    expect(Buffer.byteLength(source)).toBeLessThan(10 * 1024);
  });

  it("gives origin routes behaviors that pass requests through uncached", () => {
    for (const slot of [1, 2, 3, 4]) {
      expect(template).toContain(`OriginRoutePath${slot}:`);
      expect(template).toContain(
        `HasOriginRoute${slot}: !Not [!Equals [!Ref OriginRoutePath${slot}, ""]]`
      );
    }
    const start = template.indexOf("        CacheBehaviors:");
    const end = template.indexOf("        ViewerCertificate:", start);
    const behaviors = template.slice(start, end);
    expect(behaviors.match(/- !If/g)).toHaveLength(4);
    expect(behaviors.match(/PathPattern: !Ref OriginRoutePath\d/g)).toHaveLength(4);
    expect(behaviors.match(/CachePolicyId: 4135ea2d-6df8-44a3-9df3-4b5a84be39ad/g)).toHaveLength(4);
    expect(
      behaviors.match(/OriginRequestPolicyId: b689b0a8-53d0-40ab-baf2-68738e2966ac/g)
    ).toHaveLength(4);
    expect(behaviors.match(/- POST/g)).toHaveLength(4);
    expect(behaviors.match(/EventType: viewer-request/g)).toHaveLength(4);
    expect(behaviors.match(/FunctionARN: !GetAtt OriginRouteFunction\.FunctionARN/g)).toHaveLength(
      4
    );
    expect(behaviors).not.toContain("viewer-response");
    expect(behaviors.match(/!Ref AWS::NoValue/g)).toHaveLength(4);
  });

  it("leaves the default behavior on the static origin with the response function", () => {
    const start = template.indexOf("        DefaultCacheBehavior:");
    const end = template.indexOf("        CacheBehaviors:", start);
    const behavior = template.slice(start, end);
    expect(behavior).toContain("CachePolicyId: 658327ea-f89d-4fab-a63d-7e88639e58f6");
    expect(behavior).toContain("EventType: viewer-response");
    expect(behavior).toContain("FunctionARN: !GetAtt ViewerRequestFunction.FunctionARN");
    expect(behavior).not.toContain("OriginRouteFunction");
  });
});
