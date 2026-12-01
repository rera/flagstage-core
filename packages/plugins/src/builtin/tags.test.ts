import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { runPluginTool } from "../agent";
import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import { getPlugin } from "../registry";
import "../index";
import { tagModules } from "./tags";

const settings = (value: Record<string, unknown>) =>
  getPlugin("tags")!.settings.parse(value) as Parameters<typeof tagModules>[0];

describe("settings", () => {
  const schema = () => getPlugin("tags")!.settings;

  it("defaults to opt-in with nothing set, and takes platform ids", () => {
    expect(schema().parse({})).toMatchObject({
      consentMode: "opt-in",
      gtmContainerId: "",
      customTags: []
    });
    expect(
      schema().safeParse({
        gtmContainerId: "GTM-ABC1234",
        ga4MeasurementId: "G-ABC1234567",
        metaPixelId: "1234567890",
        tiktokPixelId: "C1A2B3C4D5E6F7G8",
        linkedinPartnerId: "123456",
        amplitudeApiKey: "a".repeat(32)
      }).success
    ).toBe(true);
  });

  it("rejects an id that is not the platform's shape, so it cannot carry script into the page", () => {
    for (const bad of [
      { gtmContainerId: 'GTM-1";alert(1)//' },
      { ga4MeasurementId: "UA-1" },
      { metaPixelId: "abc" },
      { tiktokPixelId: "x" },
      { amplitudeApiKey: "short" }
    ]) {
      expect(schema().safeParse(bad).success).toBe(false);
    }
  });

  it("checks custom tags: one of src or inline, https only, no duplicate ids", () => {
    const check = (customTags: unknown[]) => schema().safeParse({ customTags }).success;
    expect(
      check([{ id: "chat", src: "https://chat.example.com/w.js", consent: "functional" }])
    ).toBe(true);
    expect(check([{ id: "chat", src: "http://chat.example.com/w.js" }])).toBe(false);
    expect(check([{ id: "chat" }])).toBe(false);
    expect(check([{ id: "chat", src: "https://a.example/x.js", inline: "x()" }])).toBe(false);
    expect(
      check([
        { id: "a", inline: "1" },
        { id: "a", inline: "2" }
      ])
    ).toBe(false);
    expect(check([{ id: "Chat Widget", inline: "1" }])).toBe(false);
  });
});

describe("modules", () => {
  it("makes one module per tag, gated by the platform's category", () => {
    const modules = tagModules(
      settings({
        gtmContainerId: "GTM-ABC1234",
        ga4MeasurementId: "G-ABC1234567",
        amplitudeApiKey: "b".repeat(32)
      })
    );
    expect(Object.fromEntries(modules.map((m) => [m.id, m.consent]))).toEqual({
      ga4: "analytics",
      amplitude: "analytics",
      gtm: "marketing"
    });
  });

  it("orders by consent category, then platform order, then custom tags by their order", () => {
    const modules = tagModules(
      settings({
        gtmContainerId: "GTM-ABC1234",
        metaPixelId: "1234567890",
        ga4MeasurementId: "G-ABC1234567",
        customTags: [
          { id: "popup", src: "https://p.example.com/p.js", consent: "marketing", order: 2 },
          { id: "chat", src: "https://c.example.com/c.js", consent: "functional" },
          { id: "early", inline: "1", consent: "marketing", order: -5 }
        ]
      })
    );
    expect(modules.map((m) => m.id)).toEqual([
      "custom-chat",
      "ga4",
      "gtm",
      "meta-pixel",
      "custom-early",
      "custom-popup"
    ]);
  });

  it("writes a loader that carries the id as a quoted string and loads the vendor's script", () => {
    const [gtm] = tagModules(settings({ gtmContainerId: "GTM-ABC1234" }));
    expect(gtm?.source).toContain('"GTM-ABC1234"');
    expect(gtm?.source).toContain("https://www.googletagmanager.com/gtm.js?id=");
    const [meta] = tagModules(settings({ metaPixelId: "1234567890" }));
    expect(meta?.source).toContain('fbq("init","1234567890")');
  });

  it("runs: each module injects its script and calls the platform's queue", () => {
    const appended: Array<{ src?: string; text?: string }> = [];
    const window: Record<string, unknown> = {};
    const context = vm.createContext({
      window,
      document: {
        createElement: () => ({}) as { src?: string },
        head: { appendChild: (node: { src?: string; text?: string }) => void appended.push(node) }
      },
      encodeURIComponent
    });
    const run = (source: string) =>
      vm.runInContext(`(${source.replace("export default", "")})()`, context);
    for (const module of tagModules(
      settings({
        gtmContainerId: "GTM-ABC1234",
        ga4MeasurementId: "G-ABC1234567",
        metaPixelId: "1234567890",
        tiktokPixelId: "C1A2B3C4D5E6F7G8",
        linkedinPartnerId: "123456",
        amplitudeApiKey: "c".repeat(32),
        customTags: [{ id: "inline", inline: "window.__ran = true", consent: "functional" }]
      })
    )) {
      run(module.source ?? "");
    }
    const sources = appended.map((node) => node.src ?? node.text);
    expect(sources).toContain("https://www.googletagmanager.com/gtm.js?id=GTM-ABC1234");
    expect(sources).toContain("https://www.googletagmanager.com/gtag/js?id=G-ABC1234567");
    expect(sources).toContain("https://connect.facebook.net/en_US/fbevents.js");
    expect(sources).toContain("https://snap.licdn.com/li.lms-analytics/insight.min.js");
    expect(sources.some((src) => /cdn\.amplitude\.com\/script\/c{32}\.js/.test(String(src)))).toBe(
      true
    );
    expect(
      sources.some((src) =>
        String(src).startsWith(
          "https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=C1A2B3C4D5E6F7G8"
        )
      )
    ).toBe(true);
    expect(sources).toContain("window.__ran = true");
    expect((window.dataLayer as unknown[]).length).toBeGreaterThan(0);
    expect(typeof window.fbq).toBe("function");
  });
});

describe("in a build", () => {
  const run = (value: Record<string, unknown>) => {
    const pb = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: { tags: { enabled: true, settings: value } }
      }),
      readFile: () => null
    });
    const out = pb?.page("index.html", "<html><head></head><body></body></html>") ?? "";
    return {
      out,
      files: new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]))
    };
  };

  it("keeps vendor scripts out of the page and loads them through the one consent-aware loader", () => {
    const { out, files } = run({ gtmContainerId: "GTM-ABC1234", ga4MeasurementId: "G-ABC1234567" });
    expect(out).not.toContain("googletagmanager");
    expect(out.match(/islands\.js/g)).toHaveLength(1);
    const loader = files.get("_flagstage/islands.js") ?? "";
    expect(loader).toContain('"consent":"marketing"');
    expect(loader).toContain('"consent":"analytics"');
    expect(loader).toContain('"defaults":{}');
  });

  it("opt-out turns the categories on before a choice", () => {
    const { files } = run({ consentMode: "opt-out", metaPixelId: "1234567890" });
    expect(files.get("_flagstage/islands.js")).toContain(
      '"defaults":{"functional":true,"analytics":true,"marketing":true}'
    );
  });

  it("adds nothing to a site with no tag set", () => {
    const { out, files } = run({});
    expect(out).not.toContain("islands.js");
    expect(files.size).toBe(0);
  });
});

describe("discovery", () => {
  const html = `<html><head>
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-ABC1234');</script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC1234567"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-ABC1234567');</script>
<script>!function(f,b,e,v,n,t,s){}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init', '1234567890');fbq('track','PageView');</script>
<script>ttq.load('C1A2B3C4D5E6F7G8');ttq.page();</script>
<script type="text/javascript">_linkedin_partner_id = "123456";</script>
<script src="https://cdn.amplitude.com/script/${"d".repeat(32)}.js"></script>
<script src="/app.js"></script>
</head><body><noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-ABC1234" height="0" width="0"></iframe></noscript><noscript><img src="https://www.facebook.com/tr?id=1234567890&ev=PageView&noscript=1"></noscript><h1>Hi</h1></body></html>`;

  const result = discoverPlugins({
    importer: "public",
    only: ["tags"],
    pages: [{ path: "index.html", html }]
  });

  it("removes each platform's snippet and records its id", () => {
    expect(result.config.plugins.tags?.settings).toEqual({
      gtmContainerId: "GTM-ABC1234",
      ga4MeasurementId: "G-ABC1234567",
      metaPixelId: "1234567890",
      tiktokPixelId: "C1A2B3C4D5E6F7G8",
      linkedinPartnerId: "123456",
      amplitudeApiKey: "d".repeat(32)
    });
    const cleaned = result.replaced.get("index.html") ?? "";
    for (const gone of [
      "googletagmanager",
      "gtag(",
      "fbq(",
      "ttq.load",
      "_linkedin_partner_id",
      "cdn.amplitude.com",
      "facebook.com/tr"
    ]) {
      expect(cleaned).not.toContain(gone);
    }
    expect(cleaned).toContain('<script src="/app.js"></script>');
    expect(cleaned).toContain("<h1>Hi</h1>");
  });

  it("leaves a page with no vendor tags alone, and a scripts-only page keeps its other scripts", () => {
    const plain = discoverPlugins({
      importer: "public",
      only: ["tags"],
      pages: [{ path: "a.html", html: '<script src="/app.js"></script>' }]
    });
    expect(plain.claims).toEqual([]);
    expect(plain.replaced.size).toBe(0);
  });

  it("keeps conflicting tag snippets instead of silently choosing one id and deleting both", () => {
    const conflicting = discoverPlugins({
      importer: "public",
      only: ["tags"],
      pages: [
        {
          path: "a.html",
          html: `<script src="https://www.googletagmanager.com/gtm.js?id=GTM-AAAA1111"></script><script src="https://www.googletagmanager.com/gtm.js?id=GTM-BBBB2222"></script>`
        }
      ]
    });
    expect(conflicting.config.plugins.tags).toBeUndefined();
    expect(conflicting.replaced.has("a.html")).toBe(false);
    expect(conflicting.report.rejected.every((claim) => /declined/.test(claim.reason))).toBe(true);
  });

  it("round trips: the discovered config builds to the same tags the page had", () => {
    const pb = PluginBuild.create({
      configText: JSON.stringify(result.config),
      readFile: () => null
    });
    pb?.page("index.html", result.replaced.get("index.html") ?? "");
    const files = new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    const sources = [...files]
      .filter(([path]) => path.startsWith("_flagstage/m/tags/"))
      .map(([, body]) => body)
      .join("\n");
    for (const id of ["GTM-ABC1234", "G-ABC1234567", "1234567890", "C1A2B3C4D5E6F7G8", "123456"])
      expect(sources).toContain(id);
  });
});

describe("the editor tool", () => {
  it("sets and clears a tag, and refuses an id of the wrong shape", () => {
    const files = new Map<string, string>([
      [
        ".flagstage/plugins.json",
        JSON.stringify({ version: 1, plugins: { tags: { enabled: true } } })
      ]
    ]);
    const io = {
      read: (p: string) => files.get(p) ?? null,
      write: (p: string, t: string) => void files.set(p, t),
      list: () => []
    };
    const read = () =>
      JSON.parse(files.get(".flagstage/plugins.json") ?? "{}").plugins.tags.settings;
    expect(
      runPluginTool("tags_set_tag", { platform: "meta", id: "1234567890" }, io)?.error
    ).toBeUndefined();
    expect(read().metaPixelId).toBe("1234567890");
    expect(runPluginTool("tags_set_tag", { platform: "meta", id: "" }, io)?.error).toBeUndefined();
    expect(read().metaPixelId).toBe("");
    expect(runPluginTool("tags_set_tag", { platform: "gtm", id: "nope" }, io)?.error).toMatch(
      /gtmContainerId/
    );
    expect(runPluginTool("tags_set_tag", { platform: "myspace", id: "1" }, io)?.error).toMatch(
      /platform/
    );
  });
});

describe("discovery of other third-party scripts", () => {
  const sourceUrl = "https://www.example.com/";
  const find = (html: string, extra: Array<{ path: string; html: string }> = []) =>
    discoverPlugins({
      importer: "public",
      only: ["tags"],
      sourceUrl,
      pages: [{ path: "index.html", html }, ...extra]
    });
  const tags = (result: ReturnType<typeof find>) =>
    getPlugin("tags")!.settings.parse(result.config.plugins.tags?.settings ?? {}) as {
      customTags: Array<Record<string, unknown>>;
    };

  const CHAT =
    '<script async defer src="//chat.vendor.example/widget.js?k=1&amp;v=2" data-site="abc" crossorigin="anonymous"></script>';
  const LOADER =
    "<script>(function(){var s=document.createElement('script');s.src='https://track.vendor.example/t.js';document.head.appendChild(s)})()</script>";

  it("turns a vendor script and a loader snippet into disabled custom tags, in page order, and removes them", () => {
    const html = `<html><head><script src="/app.js"></script>${CHAT}${LOADER}</head><body><p>Hi</p><script defer src="https://widget.vendor.example/body.js"></script></body></html>`;
    const result = find(html);
    expect(result.config.plugins.tags).toMatchObject({ enabled: true, source: "import" });
    const custom = tags(result).customTags;
    expect(custom.map((tag) => tag.src ?? "inline")).toEqual([
      "https://chat.vendor.example/widget.js?k=1&v=2",
      "inline",
      "https://widget.vendor.example/body.js"
    ]);
    expect(custom.map((tag) => tag.order)).toEqual([0, 1, 2]);
    expect(custom[0]).toMatchObject({
      attrs: { "data-site": "abc", crossorigin: "anonymous" },
      consent: "marketing",
      when: "load"
    });
    expect(custom.map((tag) => tag.enabled)).toEqual([false, false, false]);
    expect(String(custom[1]?.inline)).toContain("track.vendor.example");
    expect(new Set(custom.map((tag) => tag.id)).size).toBe(3);
    expect(result.replaced.get("index.html")).toBe(
      '<html><head><script src="/app.js"></script></head><body><p>Hi</p></body></html>'
    );
  });

  it("keeps one entry for the same snippet on many pages", () => {
    const page = (name: string) => ({ path: name, html: `<head>${CHAT}</head>` });
    const result = find(`<head>${CHAT}</head>`, [page("a.html"), page("b.html")]);
    expect(tags(result).customTags).toHaveLength(1);
    for (const path of ["index.html", "a.html", "b.html"]) {
      expect(result.replaced.get(path)).toBe("<head></head>");
    }
  });

  it("leaves first-party, library, consent-manager, data, commented, and plain http scripts in the page", () => {
    const html = `<head>
<script src="https://static.example.com/app.js"></script>
<script src="https://www.example.com/app.js"></script>
<script src="/local.js"></script>
<script src="http://old.vendor.example/a.js"></script>
<script src="https://cdn.jsdelivr.net/npm/lib@1/lib.min.js"></script>
<script src="https://consent.cookiebot.com/uc.js"></script>
<script type="application/ld+json">{"@type":"Organization"}</script>
<script type="importmap">{"imports":{}}</script>
<!-- <script src="https://old.vendor.example/x.js"></script> -->
<noscript><script src="https://nojs.vendor.example/x.js"></script></noscript>
<script>window.dataLayer=window.dataLayer||[];var link="https://other.vendor.example/page";</script>
</head>`;
    const result = find(html);
    expect(result.claims).toEqual([]);
    expect(result.replaced.size).toBe(0);
  });

  it("leaves a script that loads in place, a document.write snippet, and a consent manager's CDN in the page", () => {
    const html = `<head>
<script src="https://js.payments.example/v3/"></script>
<script>Payments("pk_test");</script>
<script>var s=document.createElement('script');document.write('<script src="https://ads.vendor.example/a.js"><\\/script>');</script>
<script async src="https://cdn.cookielaw.org/scripttemplates/otSDKStub.js" data-domain-script="abc"></script>
<script async src="https://sdk.privacy-center.org/loader.js"></script>
</head>`;
    const result = find(html);
    expect(result.claims).toEqual([]);
    expect(result.replaced.size).toBe(0);
  });

  it("counts the other subdomains of a site imported from a subdomain as its own", () => {
    const own = '<script async src="https://static.example.co.uk/app.js"></script>';
    const result = discoverPlugins({
      importer: "public",
      only: ["tags"],
      sourceUrl: "https://blog.example.co.uk/",
      pages: [{ path: "index.html", html: `<head>${own}${CHAT}</head>` }]
    });
    expect(tags(result).customTags.map((tag) => tag.src)).toEqual([
      "https://chat.vendor.example/widget.js?k=1&v=2"
    ]);
    expect(result.replaced.get("index.html")).toBe(`<head>${own}</head>`);
  });

  it("does nothing without the address of the source site, which says what is third-party", () => {
    const result = discoverPlugins({
      importer: "public",
      only: ["tags"],
      pages: [{ path: "index.html", html: `<head>${CHAT}</head>` }]
    });
    expect(result.claims).toEqual([]);
  });

  it("adds to the tags a person set, and does not change their ids or tags", () => {
    const result = discoverPlugins({
      importer: "public",
      only: ["tags"],
      sourceUrl,
      existing: {
        version: 1,
        plugins: {
          tags: {
            enabled: true,
            source: "manual",
            settings: {
              gtmContainerId: "GTM-KEEP123",
              customTags: [{ id: "mine", inline: "x()", consent: "functional" }]
            }
          }
        }
      },
      pages: [{ path: "index.html", html: `<head>${CHAT}${CHAT}</head>` }]
    });
    const entry = result.config.plugins.tags;
    expect(entry?.source).toBe("manual");
    const settings = entry?.settings as {
      gtmContainerId: string;
      customTags: Array<{ id: string }>;
    };
    expect(settings.gtmContainerId).toBe("GTM-KEEP123");
    expect(settings.customTags.map((tag) => tag.id)).toHaveLength(2);
    expect(settings.customTags[0]?.id).toBe("mine");
    expect(result.replaced.get("index.html")).toBe("<head></head>");
  });

  it("builds nothing for a found tag until a person turns it on", () => {
    const result = find(`<head>${CHAT}</head>`);
    const found = settings(result.config.plugins.tags?.settings ?? {});
    expect(tagModules(found)).toEqual([]);
    const pb = PluginBuild.create({
      configText: JSON.stringify(result.config),
      readFile: () => null
    });
    const out = pb?.page("index.html", result.replaced.get("index.html") ?? "") ?? "";
    expect(out).not.toContain("islands.js");
    expect(out).not.toContain("flagstage:scope");
  });

  it("builds a tag with its attributes, behind its consent category, once it is on", () => {
    const result = find(`<head>${CHAT}</head>`);
    const on = settings({
      customTags: (result.config.plugins.tags?.settings as { customTags: object[] }).customTags.map(
        (tag) => ({ ...tag, enabled: true })
      )
    });
    const modules = tagModules(on);
    expect(modules).toHaveLength(1);
    expect(modules[0]?.consent).toBe("marketing");
    const source = modules[0]?.source ?? "";
    expect(source).toContain('s.src="https://chat.vendor.example/widget.js?k=1&v=2"');
    expect(source).toContain('s.setAttribute("data-site","abc")');
    expect(source).toContain('s.setAttribute("crossorigin","anonymous")');
  });

  it("rejects an attribute that would replace the script address, or has no plain name", () => {
    const check = (attrs: unknown) =>
      getPlugin("tags")!.settings.safeParse({
        customTags: [{ id: "a", src: "https://a.example/x.js", attrs }]
      }).success;
    expect(check({ "data-site": "abc" })).toBe(true);
    expect(check({ src: "https://evil.example/x.js" })).toBe(false);
    expect(check({ 'x" onerror="': "1" })).toBe(false);
  });
});
