import vm from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import { describeSettings } from "../settings-form";
import { getPlugin } from "../registry";
import { staticSecrets } from "../secrets";
import { runPublishHooks } from "../publish-hooks";
import "../index";
import { RECORDS_PATH, publishAlgoliaRecords } from "./search-algolia";

afterEach(() => {
  vi.unstubAllEnvs();
});

const page = (title: string, body: string, head = "") =>
  `<!doctype html><html><head><title>${title}</title>${head}</head><body><nav>Menu Home About</nav><main>${body}</main><footer>Copyright</footer></body></html>`;

function config(settings: Record<string, unknown> = {}) {
  return JSON.stringify({ version: 1, plugins: { search: { enabled: true, settings } } });
}

function build(pages: Record<string, string>, settings: Record<string, unknown> = {}) {
  const pb = PluginBuild.create({ configText: config(settings), readFile: () => null });
  const out = new Map<string, string>();
  for (const [path, html] of Object.entries(pages)) out.set(path, pb?.page(path, html) ?? html);
  const files = new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
  return { out, files };
}

const SITE = {
  "index.html": page("Home", "<p>Welcome to the club.</p>"),
  "news/open.html": page(
    "Open results",
    "<p>The <b>Open</b> Garden winner was announced on Sunday.</p>",
    '<meta name="description" content="Final recap"><meta property="article:section" content="News"><meta property="article:tag" content="gardening"><meta property="article:published_time" content="2026-05-01">'
  ),
  "news/hidden.html": page(
    "Hidden",
    "<p>Secret</p>",
    '<meta name="robots" content="noindex,follow">'
  ),
  "404.html": page("Not found", "<p>Missing</p>")
};

describe("settings", () => {
  it("is off until a site turns it on, uses the native index by default, and has an admin key secret", () => {
    const plugin = getPlugin("search")!;
    expect(plugin.defaultEnabled).toBe(false);
    expect(plugin.settings.parse({})).toMatchObject({ provider: "native", dryRun: false });
    expect(Object.keys(plugin.secrets)).toEqual(["admin_key"]);
  });

  it("draws a form with one field per setting", () => {
    const fields = describeSettings(getPlugin("search")!.settings);
    const names = fields.map((field) => field.name);
    expect(names).toEqual([
      "provider",
      "placeholder",
      "maxResults",
      "textLength",
      "algoliaAppId",
      "algoliaIndex",
      "algoliaSearchKey",
      "recordMapping",
      "dryRun",
      "algoliaEndpoint"
    ]);
    expect(fields.find((field) => field.name === "provider")?.choices).toEqual([
      "native",
      "algolia"
    ]);
    expect(fields.find((field) => field.name === "algoliaSearchKey")?.help).toMatch(/never/);
  });

  it("rejects values that cannot be an Algolia id, index, key, or address", () => {
    const schema = getPlugin("search")!.settings;
    expect(schema.safeParse({ algoliaAppId: "not an id" }).success).toBe(false);
    expect(schema.safeParse({ algoliaIndex: "a/b" }).success).toBe(false);
    expect(schema.safeParse({ algoliaSearchKey: "short" }).success).toBe(false);
    expect(schema.safeParse({ algoliaEndpoint: "http://evil.example" }).success).toBe(false);
    expect(
      schema.safeParse({
        algoliaAppId: "APP12345",
        algoliaEndpoint: "https://evil.example"
      }).success
    ).toBe(false);
    for (const endpoint of [
      "https://APP12345.algolia.net",
      "https://APP12345-dsn.algolia.net",
      "https://APP12345-1.algolianet.com"
    ]) {
      expect(
        schema.safeParse({ algoliaAppId: "APP12345", algoliaEndpoint: endpoint }).success
      ).toBe(true);
    }
    for (const endpoint of [
      "http://APP12345.algolia.net",
      "https://APP12345.algolia.net.evil.example",
      "https://APP12345.algolia.net:444",
      "https://APP12345.algolia.net/proxy"
    ]) {
      expect(
        schema.safeParse({ algoliaAppId: "APP12345", algoliaEndpoint: endpoint }).success
      ).toBe(false);
    }
    vi.stubEnv("FLAGSTAGE_ALGOLIA_ENDPOINTS", "http://127.0.0.1:4010");
    expect(schema.safeParse({ algoliaEndpoint: "http://127.0.0.1:4010" }).success).toBe(true);
    expect(schema.safeParse({ recordMapping: { objectID: "title" } }).success).toBe(false);
    expect(schema.safeParse({ recordMapping: { name: "nothing" } }).success).toBe(false);
  });
});

describe("native index", () => {
  it("writes an index of the published pages with their text, and leaves out noindex and 404 pages", () => {
    const { files } = build(SITE);
    const index = JSON.parse(files.get("_flagstage/search/index.json") ?? "{}") as {
      pages: Array<Record<string, unknown>>;
    };
    expect(index.pages.map((item) => item.u)).toEqual(["/", "/news/open.html"]);
    expect(index.pages[1]).toEqual({
      u: "/news/open.html",
      t: "Open results",
      d: "Final recap",
      s: "News",
      g: ["gardening"],
      x: "The Open Garden winner was announced on Sunday."
    });
    expect(files.has(RECORDS_PATH)).toBe(false);
  });

  it("leaves page text out of the index when the length is 0", () => {
    const { files } = build(SITE, { textLength: 0 });
    const text = files.get("_flagstage/search/index.json") ?? "";
    expect(text).not.toContain("winner");
  });

  it("expands the directive into a search box and loads one module with no consent wait", () => {
    const { out, files } = build({
      "index.html": page("Home", "<!--#search -->"),
      ...{ "a.html": page("A", "<p>x</p>") }
    });
    const html = out.get("index.html") ?? "";
    expect(html).toContain('role="search"');
    expect(html).toContain('placeholder="Search"');
    expect(html).not.toContain("<!--#search");
    const loader = files.get("_flagstage/islands.js") ?? "";
    expect(loader).toContain('"consent":"necessary"');
    expect(loader).toContain('"provider":"native"');
    expect(loader).toContain('"indexUrl":"/_flagstage/search/index.json"');
    expect(loader).not.toContain("algolia");
  });

  it("escapes the placeholder", () => {
    const { out } = build(
      { "index.html": page("Home", "<!--#search -->") },
      { placeholder: 'Find "it" <now>' }
    );
    expect(out.get("index.html")).toContain('placeholder="Find &quot;it&quot; &lt;now&gt;"');
  });
});

describe("Algolia records", () => {
  const settings = {
    provider: "algolia",
    algoliaAppId: "APP12345",
    algoliaIndex: "site_pages",
    algoliaSearchKey: "searchonlykey1234"
  };

  it("writes one record per page, keyed by address, with the mapped attributes", () => {
    const { files } = build(SITE, {
      ...settings,
      recordMapping: { name: "title", link: "url", summary: "description", topic: "section" }
    });
    const { records } = JSON.parse(files.get(RECORDS_PATH) ?? "{}") as { records: unknown[] };
    expect(records).toEqual([
      { objectID: "/", link: "/", name: "Home" },
      {
        objectID: "/news/open.html",
        link: "/news/open.html",
        name: "Open results",
        summary: "Final recap",
        topic: "News"
      }
    ]);
    expect(files.has("_flagstage/search/index.json")).toBe(false);
  });

  it("gives the browser the search-only key and the attribute names, and nothing else", () => {
    const { files } = build(SITE, {
      ...settings,
      recordMapping: { name: "title", link: "url" }
    });
    const loader = files.get("_flagstage/islands.js") ?? "";
    expect(loader).toContain('"key":"searchonlykey1234"');
    expect(loader).toContain('"endpoint":"https://APP12345-dsn.algolia.net"');
    expect(loader).toContain('"fields":{"title":"name","url":"link","description":"description"}');
    expect(loader).not.toContain("admin");
  });

  it("writes no browser module until the app, index, and search key are all set", () => {
    const { files } = build(SITE, { ...settings, algoliaSearchKey: "" });
    expect(files.has("_flagstage/islands.js")).toBe(false);
  });
});

describe("publish to a provider", () => {
  const settings = {
    provider: "algolia",
    algoliaAppId: "APP12345",
    algoliaIndex: "site_pages",
    algoliaSearchKey: "searchonlykey1234"
  };
  const ADMIN = "admin-key-never-leaks-0001";

  /** An Algolia that keeps objects by ID and answers the batch endpoint. */
  function mockAlgolia(options: { failOnCall?: number } = {}) {
    const objects = new Map<string, unknown>();
    const calls: Array<{ url: string; headers: Record<string, string>; actions: string[] }> = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        requests: Array<{ action: string; body: { objectID: string } }>;
      };
      calls.push({
        url: String(url),
        headers: init?.headers as Record<string, string>,
        actions: body.requests.map((item) => `${item.action}:${item.body.objectID}`)
      });
      if (options.failOnCall === calls.length) {
        return new Response(JSON.stringify({ message: `Nope ${ADMIN}`, status: 500 }), {
          status: 500
        });
      }
      for (const item of body.requests) {
        if (item.action === "updateObject") objects.set(item.body.objectID, item.body);
        else objects.delete(item.body.objectID);
      }
      return new Response(JSON.stringify({ taskID: calls.length }));
    }) as typeof fetch;
    return { objects, calls, fetcher };
  }

  function run(
    files: Map<string, string>,
    extra: {
      fetcher: typeof fetch;
      state?: unknown;
      overrides?: Record<string, unknown>;
      admin?: string;
      logs?: string[];
    }
  ) {
    const text = (path: string) => files.get(path);
    return runPublishHooks({
      configText: config({ ...settings, ...extra.overrides }),
      site: { siteId: "site-1" },
      readFile: async (path) => {
        const body = text(path);
        return body === undefined ? null : new TextEncoder().encode(body);
      },
      secrets: staticSecrets({
        search: extra.admin === "" ? {} : { admin_key: extra.admin ?? ADMIN }
      }),
      states: new Map(extra.state === undefined ? [] : [["search", extra.state]]),
      fetch: extra.fetcher,
      log: (line) => extra.logs?.push(line)
    });
  }

  it("sends every record the first time, with the admin key as a server-side header", async () => {
    const algolia = mockAlgolia();
    const { files } = build(SITE, settings);
    const [outcome] = await run(files, { fetcher: algolia.fetcher });
    expect(outcome).toMatchObject({ plugin: "search", ok: true });
    expect(outcome?.summary).toMatch(/Added or updated 2 records and removed 0/);
    expect([...algolia.objects.keys()]).toEqual(["/", "/news/open.html"]);
    expect(algolia.calls).toHaveLength(1);
    expect(algolia.calls[0]?.url).toBe("https://app12345.algolia.net/1/indexes/site_pages/batch");
    expect(algolia.calls[0]?.headers["x-algolia-api-key"]).toBe(ADMIN);
    expect(algolia.calls[0]?.headers["x-algolia-application-id"]).toBe("APP12345");
  });

  it("sends nothing when nothing changed, and only the changed or removed records after an edit", async () => {
    const algolia = mockAlgolia();
    const first = build(SITE, settings);
    const [one] = await run(first.files, { fetcher: algolia.fetcher });
    const unchanged = await run(first.files, { fetcher: algolia.fetcher, state: one?.state });
    expect(algolia.calls).toHaveLength(1);
    expect(unchanged[0]?.summary).toMatch(/up to date/);

    const edited = build(
      {
        ...SITE,
        "news/open.html": page("Open results", "<p>New text.</p>"),
        "news/extra.html": page("Extra", "<p>More.</p>")
      },
      settings
    );
    const [two] = await run(edited.files, { fetcher: algolia.fetcher, state: unchanged[0]?.state });
    expect(algolia.calls).toHaveLength(2);
    expect(algolia.calls[1]?.actions).toEqual([
      "updateObject:/news/extra.html",
      "updateObject:/news/open.html"
    ]);

    const trimmed = build({ "index.html": SITE["index.html"] }, settings);
    await run(trimmed.files, { fetcher: algolia.fetcher, state: two?.state });
    expect(algolia.calls[2]?.actions).toEqual([
      "deleteObject:/news/extra.html",
      "deleteObject:/news/open.html"
    ]);
    expect([...algolia.objects.keys()]).toEqual(["/"]);
  });

  it("removes the record of a page that became noindex", async () => {
    const algolia = mockAlgolia();
    const first = build(SITE, settings);
    const [one] = await run(first.files, { fetcher: algolia.fetcher });
    const hidden = build(
      {
        ...SITE,
        "news/open.html": page("Open results", "<p>x</p>", '<meta name="robots" content="noindex">')
      },
      settings
    );
    await run(hidden.files, { fetcher: algolia.fetcher, state: one?.state });
    expect(algolia.calls[1]?.actions).toEqual(["deleteObject:/news/open.html"]);
  });

  it("logs the records and sends nothing in dry-run mode", async () => {
    const algolia = mockAlgolia();
    const logs: string[] = [];
    const { files } = build(SITE, { ...settings, dryRun: true });
    const [outcome] = await run(files, {
      fetcher: algolia.fetcher,
      overrides: { dryRun: true },
      admin: "",
      logs
    });
    expect(algolia.calls).toEqual([]);
    expect(outcome).toMatchObject({ ok: true });
    expect(outcome?.summary).toMatch(/Dry run: 2 to add or update, 0 to remove/);
    expect(logs.some((line) => line.includes('"objectID":"/news/open.html"'))).toBe(true);
    expect(outcome?.state).toBeUndefined();
  });

  it("asks for the admin key instead of calling Algolia without one", async () => {
    const algolia = mockAlgolia();
    const { files } = build(SITE, settings);
    const [outcome] = await run(files, { fetcher: algolia.fetcher, admin: "" });
    expect(outcome?.ok).toBe(false);
    expect(outcome?.summary).toMatch(/admin key/);
    expect(algolia.calls).toEqual([]);
  });

  it("keeps progress when a call fails, scrubs the key from the message, and resumes next time", async () => {
    const pages: Record<string, string> = { "index.html": SITE["index.html"] };
    for (let i = 0; i < 600; i += 1) pages[`p/page-${i}.html`] = page(`Page ${i}`, `<p>${i}</p>`);
    const { files } = build(pages, settings);
    const broken = mockAlgolia({ failOnCall: 2 });
    const logs: string[] = [];
    const [failed] = await run(files, { fetcher: broken.fetcher, logs });
    expect(failed?.ok).toBe(false);
    expect(failed?.summary).toContain("Sent 500");
    expect(failed?.summary).toContain("Algolia answered 500");
    expect(failed?.summary).not.toContain(ADMIN);
    expect(JSON.stringify(logs)).not.toContain(ADMIN);
    expect(broken.objects.size).toBe(500);

    const healthy = mockAlgolia();
    const [resumed] = await run(files, { fetcher: healthy.fetcher, state: failed?.state });
    expect(resumed?.ok).toBe(true);
    expect(healthy.calls).toHaveLength(1);
    expect(healthy.calls[0]?.actions).toHaveLength(101);
  });

  it("scrubs the admin key before truncating a provider error", async () => {
    const { files } = build(SITE, settings);
    const prefix = "x".repeat(195);
    const fetcher = (async () =>
      new Response(JSON.stringify({ message: `${prefix}${ADMIN}` }), {
        status: 403
      })) as typeof fetch;

    const [failed] = await run(files, { fetcher });

    expect(failed?.ok).toBe(false);
    expect(failed?.summary).not.toContain(ADMIN.slice(0, 5));
  });

  it("starts over when the app or index changes, and does nothing for the native provider", async () => {
    const algolia = mockAlgolia();
    const { files } = build(SITE, settings);
    const [one] = await run(files, { fetcher: algolia.fetcher });
    await run(files, {
      fetcher: algolia.fetcher,
      state: one?.state,
      overrides: { algoliaIndex: "other_index" }
    });
    expect(algolia.calls).toHaveLength(2);
    expect(algolia.calls[1]?.url).toContain("/indexes/other_index/batch");
    expect(algolia.calls[1]?.actions).toHaveLength(2);

    const native = await run(files, {
      fetcher: algolia.fetcher,
      overrides: { provider: "native" }
    });
    expect(native).toEqual([{ plugin: "search", ok: true, summary: "", state: undefined }]);
    expect(algolia.calls).toHaveLength(2);
  });

  it("sends requests to a configured endpoint", async () => {
    vi.stubEnv("FLAGSTAGE_ALGOLIA_ENDPOINTS", "http://127.0.0.1:4010");
    const algolia = mockAlgolia();
    const { files } = build(SITE, settings);
    await run(files, {
      fetcher: algolia.fetcher,
      overrides: { algoliaEndpoint: "http://127.0.0.1:4010/" }
    });
    expect(algolia.calls[0]?.url).toBe("http://127.0.0.1:4010/1/indexes/site_pages/batch");
  });

  it("does not send the admin key to an editor-configured endpoint outside the operator allowlist", async () => {
    const calls: RequestInit[] = [];
    let secretReads = 0;
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {});
      return new Response("{}");
    }) as typeof fetch;
    const { files } = build(SITE, settings);

    const outcome = await publishAlgoliaRecords({
      settings: {
        ...settings,
        algoliaEndpoint: "https://evil.example",
        dryRun: false
      },
      site: { siteId: "site-1" },
      state: undefined,
      readFile: async (path) => {
        const body = files.get(path);
        return body === undefined ? null : new TextEncoder().encode(body);
      },
      secret: async () => {
        secretReads += 1;
        return ADMIN;
      },
      fetch: fetcher,
      log: () => undefined
    });

    expect(outcome.error).toMatch(/not allowed/i);
    expect(secretReads).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe("discovery", () => {
  const found = (html: string, sourceUrl = "https://www.club.example/") =>
    discoverPlugins({
      importer: "public",
      only: ["search"],
      sourceUrl,
      pages: [{ path: "index.html", html: page("Home", html) }]
    });

  it.each([
    '<form role="search" action="/" method="get"><input type="search" name="q"></form>',
    '<form action="/search" method="get"><input type="text" name="query"></form>',
    '<form action="/find"><input type="search" name="term" placeholder="Find"></form>',
    '<form action="/go"><input type="text" name="s"><input type="submit" value="Go"></form>',
    '<form action="https://club.example/search"><input name="q"></form>'
  ])("replaces a search form with the directive: %s", (form) => {
    const result = found(`<p>Hi</p>${form}`);
    const html = result.replaced.get("index.html") ?? "";
    expect(html).toContain("<!--#search -->");
    expect(html).not.toContain("<form");
    expect(result.config.plugins.search).toMatchObject({ enabled: true, source: "import" });
  });

  it("keeps the placeholder the old box used", () => {
    const result = found(
      '<form role="search"><input type="search" name="q" placeholder="Find a page"></form>'
    );
    expect(result.config.plugins.search?.settings).toEqual({ placeholder: "Find a page" });
  });

  it.each([
    '<form action="/contact"><input type="text" name="name"><input type="email" name="email"></form>',
    '<form action="/login"><input type="text" name="user"><input type="password" name="pw"></form>',
    '<form action="/join"><input type="text" name="q"><textarea name="msg"></textarea></form>',
    '<form role="search" action="https://www.google.com/search"><input name="q"></form>',
    '<form action="/f/0123456789abcdef/search"><input name="q"></form>',
    '<form action="/subscribe"><input type="text" name="email"></form>'
  ])("leaves other forms alone: %s", (form) => {
    const result = found(form);
    expect(result.claims).toEqual([]);
    expect(result.replaced.size).toBe(0);
  });

  it("finds an Algolia setup and hands the app and index over, leaving the provider native", () => {
    const result = found(
      `<script src="https://cdn.jsdelivr.net/npm/algoliasearch@4/dist/algoliasearch-lite.umd.js"></script>
<script>const client = algoliasearch('LIVEAPP123', 'abcdef0123456789'); const index = client.initIndex('acme_content');</script>`
    );
    expect(result.config.plugins.search).toEqual({
      enabled: false,
      settings: { algoliaAppId: "LIVEAPP123", algoliaIndex: "acme_content" },
      source: "import"
    });
    expect(JSON.stringify(result.config)).not.toContain("abcdef0123456789");
    expect(result.claims[0]?.evidence).toContain("LIVEAPP123");
    expect(result.replaced.size).toBe(0);
  });

  it("turns Search on and prefills Algolia when a page has both a form and an Algolia widget", () => {
    const result = found(
      `<form role="search"><input type="search" name="q"></form>
<script>instantsearch({ appId: 'LIVEAPP123', indexName: 'acme_content' })</script>`
    );
    expect(result.config.plugins.search).toMatchObject({
      enabled: true,
      settings: { algoliaAppId: "LIVEAPP123", algoliaIndex: "acme_content" }
    });
  });

  it("round trips: what discovery writes, the build turns into a working box", () => {
    const result = found('<form role="search"><input type="search" name="q"></form>');
    const { out } = build({ "index.html": result.replaced.get("index.html") ?? "" });
    expect(out.get("index.html")).toContain('class="fs-search"');
  });
});

type Fake = {
  tag: string;
  children: Fake[];
  attrs: Record<string, string>;
  text: string;
  className: string;
  href: string;
  value: string;
  handlers: Record<string, Array<(event?: unknown) => void>>;
  textContent: string;
  appendChild(child: Fake): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | undefined;
  removeAttribute(name: string): void;
  addEventListener(event: string, handler: (event?: unknown) => void): void;
  querySelector(selector: string): Fake | null;
};

function fake(tag: string): Fake {
  return {
    tag,
    children: [],
    attrs: {},
    text: "",
    className: "",
    href: "",
    value: "",
    handlers: {},
    get textContent() {
      return this.text;
    },
    set textContent(value: string) {
      this.text = value;
      this.children = [];
    },
    appendChild(child) {
      this.children.push(child);
    },
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    getAttribute(name) {
      return this.attrs[name];
    },
    removeAttribute(name) {
      delete this.attrs[name];
    },
    addEventListener(event, handler) {
      (this.handlers[event] ??= []).push(handler);
    },
    querySelector: () => null
  };
}

describe("the browser module", () => {
  const source = (() => {
    const { files } = build({ "a.html": page("A", "<p>x</p>") });
    const path = [...files.keys()].find((key) => key.startsWith("_flagstage/m/search/")) ?? "";
    return files.get(path) ?? "";
  })();

  async function run(
    config: object,
    fetcher: typeof fetch,
    options: { query?: string; submit?: boolean; search?: string }
  ) {
    const root = fake("div");
    const input = fake("input");
    const results = fake("div");
    const form = fake("form");
    const parts: Record<string, Fake> = { input, ".fs-search-results": results, form };
    root.querySelector = (selector) => parts[selector] ?? null;
    let timers: Array<() => void> = [];
    const context = vm.createContext({
      document: { querySelectorAll: () => [root], createElement: fake },
      window: { location: { search: options.search ?? "" } },
      URLSearchParams,
      fetch: fetcher,
      setTimeout: (fn: () => void) => timers.push(fn),
      clearTimeout: () => undefined
    });
    const start = vm.runInContext(`(${source.replace("export default", "")})`, context) as (
      config: object
    ) => void;
    start(config);
    if (options.query) {
      input.value = options.query;
      if (options.submit) form.handlers.submit?.[0]?.({ preventDefault: () => undefined });
      else {
        input.handlers.input?.[0]?.();
        const due = timers;
        timers = [];
        for (const timer of due) timer();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    return results;
  }

  const index = {
    pages: [
      { u: "/", t: "Home", d: "", s: "", g: [], x: "Welcome to the club" },
      {
        u: "/news/open",
        t: "Open results",
        d: "Final results",
        s: "News",
        g: ["gardening"],
        x: "The winner"
      },
      { u: "/news/other", t: "Weekly news", d: "", s: "News", g: [], x: "open positions" },
      { u: "/x", t: "Unrelated", d: "", s: "", g: [], x: "nothing here" }
    ]
  };
  const native = { provider: "native", maxResults: 2, indexUrl: "/_flagstage/search/index.json" };
  const links = (results: Fake) =>
    results.children[0]?.children.map((item) => item.children[0]?.href);
  const serve = (async () => new Response(JSON.stringify(index))) as typeof fetch;

  it("ranks a title match above a text match in the native index and caps the list", async () => {
    const results = await run(native, serve, { query: "open" });
    expect(links(results)).toEqual(["/news/open", "/news/other"]);
  });

  it("says so when nothing matches", async () => {
    const results = await run(native, serve, { query: "zzzz" });
    expect(results.children[0]?.text).toBe("No results for \u201czzzz\u201d.");
  });

  it("does not search for a single character", async () => {
    const results = await run(native, serve, { query: "o" });
    expect(results.children).toEqual([]);
  });

  it("starts a search from ?q=, so a form submitted without script still works", async () => {
    const results = await run(native, serve, { search: "?q=winner" });
    expect(links(results)).toEqual(["/news/open"]);
  });

  it("asks Algolia with the search-only key, reads the attributes it was told to, and drops unsafe links", async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body))
      });
      return new Response(
        JSON.stringify({
          hits: [
            { objectID: "/a", name: "A story", link: "/a", summary: "About a" },
            { objectID: "x", name: "Bad", link: "javascript:alert(1)" }
          ]
        })
      );
    }) as unknown as typeof fetch;
    const results = await run(
      {
        provider: "algolia",
        maxResults: 5,
        algolia: {
          appId: "APP12345",
          index: "site_pages",
          key: "searchonlykey1234",
          endpoint: "https://APP12345-dsn.algolia.net",
          fields: { title: "name", url: "link", description: "summary" }
        }
      },
      fetcher,
      { query: "story", submit: true }
    );
    expect(seen[0]?.url).toBe("https://APP12345-dsn.algolia.net/1/indexes/site_pages/query");
    expect(seen[0]?.headers["x-algolia-api-key"]).toBe("searchonlykey1234");
    expect(seen[0]?.body).toMatchObject({ query: "story", hitsPerPage: 5 });
    expect(links(results)).toEqual(["/a"]);
    expect(results.children[0]?.children[0]?.children[0]?.text).toBe("A story");
  });
});
