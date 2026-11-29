import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  discoverPlugins,
  getPlugin,
  routeUrl,
  runPluginRoute,
  staticSecrets,
  type PluginRoute
} from "flagstage/plugins";

import { buildLocalSite, registerSitePlugins } from "./site.js";

const site = { siteId: "site-1", appOrigin: "https://app.example.com" };
let work = "";

before(() => {
  work = mkdtempSync(join(tmpdir(), "site-repo-"));
});
after(() => rmSync(work, { recursive: true, force: true }));

function scoreboard() {
  const plugin = getPlugin("scoreboard");
  assert.ok(plugin, "the scoreboard plugin is registered");
  return plugin;
}

describe("the scoreboard plugin", () => {
  it("is loaded from flagstage.config.json", async () => {
    assert.deepEqual(await registerSitePlugins(), ["scoreboard"]);
    const plugin = scoreboard();
    assert.equal(plugin.label, "Scoreboard");
    assert.equal(plugin.apiVersion, 1);
    assert.equal(plugin.defaultEnabled, false);
    assert.deepEqual(plugin.settings.parse({}), { heading: "Results", limit: 10 });
    assert.deepEqual(Object.keys(plugin.secrets), ["api_key"]);
  });

  it("is discovered on an import, which turns the empty element into a directive", async () => {
    await registerSitePlugins();
    const html = `<body><div class="scoreboard" data-event="club-open"></div></body>`;
    const result = discoverPlugins({
      importer: "crawl",
      only: ["scoreboard"],
      pages: [{ path: "index.html", html }]
    });
    assert.equal(result.claims.length, 1);
    assert.equal(
      result.replaced.get("index.html"),
      `<body><!--#scoreboard event="club-open" --></body>`
    );
    assert.equal(result.config.plugins.scoreboard?.enabled, true);
    assert.deepEqual(
      result.report.accepted.map((claim) => claim.plugin),
      ["scoreboard"]
    );
  });

  it("does not claim a page without a scoreboard", async () => {
    await registerSitePlugins();
    const result = discoverPlugins({
      importer: "crawl",
      only: ["scoreboard"],
      pages: [{ path: "index.html", html: "<body><p>Hello</p></body>" }]
    });
    assert.equal(result.claims.length, 0);
    assert.equal(result.config.plugins.scoreboard, undefined);
  });

  it("renders on a build, with the settings from the site's plugins.json", async () => {
    const outputDir = join(work, "out");
    await buildLocalSite(outputDir, site);
    const page = readFileSync(join(outputDir, "index.html"), "utf8");
    assert.match(page, /<section class="scoreboard" data-event="club-open" data-limit="5">/);
    assert.match(page, /<h2>Club Open results<\/h2>/);
    assert.doesNotMatch(page, /<!--#scoreboard/);
    assert.match(page, /<header><a href="\/">Example Club<\/a><\/header>/);
    assert.match(page, /\/_flagstage\/islands\.js/);

    const modules = readdirSync(join(outputDir, "_flagstage", "m", "scoreboard"));
    assert.equal(modules.length, 1);
    const manifest = readFileSync(join(outputDir, "_flagstage", "islands.js"), "utf8");
    assert.ok(manifest.includes(routeUrl(site, "scoreboard", "results/")));
  });

  it("adds no browser module when the build has no site id or app origin", async () => {
    const outputDir = join(work, "bare");
    await buildLocalSite(outputDir);
    assert.equal(existsSync(join(outputDir, "_flagstage", "m", "scoreboard")), false);
    assert.match(readFileSync(join(outputDir, "index.html"), "utf8"), /class="scoreboard"/);
  });

  it("leaves a scoreboard element alone in the browser when the build did not expand it", async () => {
    await registerSitePlugins();
    const [module] = scoreboard().hooks.client?.({ settings: {}, site }) ?? [];
    assert.ok(module?.source);
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    const raw = { dataset: { event: "club-open" }, querySelector: () => null };
    Object.assign(globalThis, { document: { querySelectorAll: () => [raw] } });
    globalThis.fetch = (async (input: string) => {
      calls.push(input);
      return new Response(JSON.stringify({ results: [] }));
    }) as typeof fetch;
    try {
      const run = (await import(`data:text/javascript,${encodeURIComponent(module.source)}`))
        .default as (config: unknown) => void;
      run(module.config);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      globalThis.fetch = realFetch;
      Reflect.deleteProperty(globalThis, "document");
    }
    assert.deepEqual(calls, []);
  });

  describe("route", () => {
    async function run(url: string, secrets = staticSecrets({ scoreboard: { api_key: "k-1" } })) {
      await registerSitePlugins();
      const plugin = scoreboard();
      const routes = plugin.hooks.routes?.({ settings: {}, site }) as PluginRoute[];
      const calls: Array<{ url: string; headers: Headers }> = [];
      const response = await runPluginRoute({
        plugin,
        settings: {},
        site,
        routes,
        request: new Request(url),
        path: new URL(url).pathname.replace(/^\//, ""),
        secrets,
        fetch: async (input, init) => {
          calls.push({ url: String(input), headers: new Headers(init?.headers) });
          return new Response(JSON.stringify({ results: [{ name: "A. Player", score: -4 }] }), {
            headers: { "content-type": "application/json" }
          });
        }
      });
      return { response, calls };
    }

    it("proxies to the fixed upstream with the key added on the server", async () => {
      const { response, calls } = await run(
        "https://app.example.com/results/club-open?limit=5&drop=me"
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "public, max-age=30");
      assert.deepEqual(await response.json(), { results: [{ name: "A. Player", score: -4 }] });
      assert.equal(calls.length, 1);
      assert.equal(
        calls[0]?.url,
        "https://api.scores.example.com/v1/events/club-open/results?limit=5"
      );
      assert.equal(calls[0]?.headers.get("x-api-key"), "k-1");
    });

    it("answers 503 and calls nothing while the site has no key", async () => {
      const { response, calls } = await run(
        "https://app.example.com/results/club-open",
        staticSecrets({})
      );
      assert.equal(response.status, 503);
      assert.equal(calls.length, 0);
    });

    it("answers 404 for a path the plugin does not serve", async () => {
      const { response } = await run("https://app.example.com/other");
      assert.equal(response.status, 404);
    });
  });
});
