import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import "../index";

const APP = "https://app.example.net";

function build(value: Record<string, unknown>, others: Record<string, unknown> = {}) {
  const pb = PluginBuild.create({
    configText: JSON.stringify({
      version: 1,
      plugins: { seo: { enabled: false }, tags: { enabled: true, settings: value }, ...others }
    }),
    site: { appOrigin: APP },
    readFile: () => null
  });
  return {
    page: (path: string, html: string) => pb?.page(path, html) ?? "",
    files: () => new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]))
  };
}

const PAGE =
  '<!doctype html><html><head><title>Hi</title><script src="/app.js"></script></head><body><h1>Hi</h1></body></html>';

type Listener = (event: { type: string; detail?: unknown }) => void;

/**
 * Runs a built page in a stand-in browser: its inline head scripts in order,
 * then the loader, with each module file served from the build. Records every
 * script a module adds and every entry on the data layer.
 */
function visit(input: {
  out: string;
  files: Map<string, string>;
  hostname?: string;
  stored?: Record<string, boolean>;
  globals?: Record<string, unknown>;
  /** Hold what the browser would run when idle, or after a timeout, until `flush` is called. */
  idle?: "callback" | "timer";
  /** Make the imports of modules whose file name has this text finish after a turn of the event loop, as a slow fetch does. */
  slowImports?: string;
}) {
  const waiting: Array<() => void> = [];
  const listeners = new Map<string, Listener[]>();
  const added: string[] = [];
  const store: Record<string, string> = input.stored
    ? { "flagstage:consent": JSON.stringify(input.stored) }
    : {};
  const scopes = [...input.out.matchAll(/<meta name="flagstage:scope" content="([^"]*)">/g)].map(
    (match) => ({ getAttribute: () => match[1] })
  );
  const target = {
    addEventListener: (name: string, listener: Listener) =>
      void listeners.set(name, [...(listeners.get(name) ?? []), listener]),
    dispatchEvent: (event: { type: string }) => {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
      return true;
    }
  };
  const node = (where: string) => ({
    insertBefore: (script: { src?: string; text?: string }) =>
      void added.push(`${where}-open:${script.src ?? script.text}`),
    appendChild: (script: { src?: string; text?: string }) =>
      void added.push(`${where}:${script.src ?? script.text}`),
    firstChild: null
  });
  const window: Record<string, unknown> = {
    ...target,
    location: { hostname: input.hostname ?? "www.example.com" },
    console,
    ...(input.idle === "callback"
      ? { requestIdleCallback: (fn: () => void) => void waiting.push(fn) }
      : {}),
    ...input.globals
  };
  window.document = {
    ...target,
    readyState: "complete",
    createElement: () => ({ setAttribute: () => undefined }),
    querySelectorAll: (selector: string) => (selector.includes("flagstage:scope") ? scopes : []),
    head: node("head"),
    body: node("body")
  };
  const context = vm.createContext({
    ...window,
    window,
    document: window.document,
    CustomEvent: class {
      constructor(
        public type: string,
        init: { detail: unknown }
      ) {
        this.detail = init.detail;
      }
      detail: unknown;
    },
    localStorage: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => void (store[key] = value)
    },
    encodeURIComponent,
    requestIdleCallback: window.requestIdleCallback,
    setTimeout: (fn: () => void) => (input.idle === "timer" ? void waiting.push(fn) : fn())
  });
  (context as Record<string, unknown>).__import = (src: string) => {
    const body = input.files.get(src.slice(1));
    if (body === undefined) return Promise.reject(new Error(`no file ${src}`));
    const run = vm.runInContext(`(${body.replace("export default", "")})`, context) as (
      ...args: unknown[]
    ) => void;
    const loaded = { default: run };
    return input.slowImports && src.includes(input.slowImports)
      ? new Promise((resolve) => setImmediate(() => resolve(loaded)))
      : Promise.resolve(loaded);
  };
  for (const script of input.out.matchAll(
    /<script data-flagstage-tags="[^"]*">([\s\S]*?)<\/script>/g
  )) {
    vm.runInContext(script[1] ?? "", context);
  }
  const loader = (input.files.get("_flagstage/islands.js") ?? "").replace(
    /\bimport\(entry\.src\)/,
    "__import(entry.src)"
  );
  vm.runInContext(loader, context);
  const dataLayer = () =>
    (((window as { dataLayer?: unknown[] }).dataLayer ?? []) as unknown[]).map((entry) =>
      Array.from(entry as ArrayLike<unknown>)
    );
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const consent = () =>
    (
      window as unknown as {
        flagstage: { consent: { set(choices: object): void; get(): Record<string, boolean> } };
      }
    ).flagstage.consent;
  const flush = () => waiting.splice(0).forEach((fn) => fn());
  return { window, added, dataLayer, settle, consent, store, flush, fire: target.dispatchEvent };
}

const SIGNALS = (analytics: string, ad: string) => ({
  analytics_storage: analytics,
  ad_storage: ad,
  ad_user_data: ad,
  ad_personalization: ad
});

describe("Google Consent Mode", () => {
  it("is not written unless it is turned on", () => {
    const { page } = build({ ga4MeasurementId: "G-ABC1234567" });
    expect(page("index.html", PAGE)).not.toContain("consent");
  });

  it("goes first in the head, before the page's own scripts and the loader", () => {
    const { page } = build({ ga4MeasurementId: "G-ABC1234567", googleConsentMode: true });
    const out = page("index.html", PAGE);
    const consent = out.indexOf('<script data-flagstage-tags="consent-mode">');
    expect(consent).toBe(out.indexOf("<head>") + "<head>".length);
    expect(consent).toBeLessThan(out.indexOf("/app.js"));
    expect(consent).toBeLessThan(out.indexOf("/_flagstage/islands.js"));
    expect(out.match(/consent-mode/g)).toHaveLength(1);
  });

  it("is still written for a page with no head, ahead of the loader", () => {
    const { page } = build({ ga4MeasurementId: "G-ABC1234567", googleConsentMode: true });
    const out = page("a.html", "<p>fragment</p>");
    expect(out.indexOf("consent-mode")).toBeLessThan(out.indexOf("islands.js"));
  });

  it("sets every signal to denied before any Google tag runs, in opt-in mode", async () => {
    const { page, files } = build({
      ga4MeasurementId: "G-ABC1234567",
      gtmContainerId: "GTM-ABC1234",
      googleConsentMode: true
    });
    const out = page("index.html", PAGE);
    const view = visit({ out, files: files() });
    await view.settle();
    expect(view.dataLayer()).toEqual([["consent", "default", SIGNALS("denied", "denied")]]);
    expect(view.added).toEqual([]);

    view.consent().set({ analytics: true });
    await view.settle();
    const layer = view.dataLayer();
    expect(layer[1]).toEqual(["consent", "update", SIGNALS("granted", "denied")]);
    const configIndex = layer.findIndex((entry) => entry[0] === "config");
    expect(configIndex).toBeGreaterThan(1);
    expect(view.added).toEqual(["head:https://www.googletagmanager.com/gtag/js?id=G-ABC1234567"]);

    view.consent().set({ marketing: true });
    await view.settle();
    expect(
      view
        .dataLayer()
        .filter((entry) => entry[1] === "update")
        .at(-1)
    ).toEqual(["consent", "update", SIGNALS("granted", "granted")]);
    expect(view.added).toContain("head:https://www.googletagmanager.com/gtm.js?id=GTM-ABC1234");
  });

  it("updates before the tag a grant starts, so the tag never sees denied for a category it was granted", async () => {
    const { page, files } = build({ metaPixelId: "1234567890", googleConsentMode: true });
    const view = visit({ out: page("index.html", PAGE), files: files() });
    const seen: string[] = [];
    (
      view.window.document as { addEventListener: (n: string, l: () => void) => void }
    ).addEventListener("flagstage:consent", () =>
      seen.push(`update-before-load:${view.added.length === 0}`)
    );
    view.consent().set({ marketing: true });
    await view.settle();
    expect(seen).toEqual(["update-before-load:true"]);
  });

  it("starts granted in opt-out mode, and a refusal makes it denied", async () => {
    const { page, files } = build({
      consentMode: "opt-out",
      ga4MeasurementId: "G-ABC1234567",
      googleConsentMode: true
    });
    const view = visit({ out: page("index.html", PAGE), files: files() });
    await view.settle();
    expect(view.dataLayer()[0]).toEqual(["consent", "default", SIGNALS("granted", "granted")]);
    view.consent().set({ analytics: false, marketing: false });
    expect(view.dataLayer().find((entry) => entry[1] === "update")).toEqual([
      "consent",
      "update",
      SIGNALS("denied", "denied")
    ]);
  });

  it("restores the choice a visitor made on an earlier visit, right after the defaults", async () => {
    const { page, files } = build({ ga4MeasurementId: "G-ABC1234567", googleConsentMode: true });
    const view = visit({
      out: page("index.html", PAGE),
      files: files(),
      stored: { analytics: true, marketing: false }
    });
    await view.settle();
    expect(view.dataLayer().slice(0, 2)).toEqual([
      ["consent", "default", SIGNALS("denied", "denied")],
      ["consent", "update", SIGNALS("granted", "denied")]
    ]);
  });
});

describe("a consent platform", () => {
  const settings = {
    consentPlatform: "onetrust",
    ga4MeasurementId: "G-ABC1234567",
    metaPixelId: "1234567890",
    googleConsentMode: true
  };

  it("loads first, and on every host, so a choice already made reaches the tags before they start", () => {
    const { page, files } = build(settings);
    page("index.html", PAGE);
    const manifest = JSON.parse(
      (files().get("_flagstage/islands.js") ?? "").match(/__flagstageIslands=(\{.*?\});\n/)?.[1] ??
        "{}"
    ) as { modules: Array<{ id: string; consent: string; hosts?: unknown }> };
    expect(manifest.modules.map((module) => module.id)).toEqual([
      "tags/consent-platform",
      "tags/ga4",
      "tags/meta-pixel"
    ]);
    expect(manifest.modules[0]).toMatchObject({ consent: "necessary" });
    expect(manifest.modules[0]?.hosts).toBeUndefined();
  });

  it("runs no tag until the platform says its category is granted, and none before it has said anything", async () => {
    const { page, files } = build(settings);
    const view = visit({ out: page("index.html", PAGE), files: files() });
    await view.settle();
    expect(view.added).toEqual([]);

    view.window.OnetrustActiveGroups = ",C0001,C0002,";
    view.fire({ type: "OneTrustGroupsUpdated" });
    await view.settle();
    expect(view.added).toEqual(["head:https://www.googletagmanager.com/gtag/js?id=G-ABC1234567"]);
    expect(view.dataLayer().filter((entry) => entry[1] === "update")).toEqual([
      ["consent", "update", SIGNALS("granted", "denied")]
    ]);

    view.window.OnetrustActiveGroups = ",C0001,C0002,C0004,";
    view.fire({ type: "OneTrustGroupsUpdated" });
    await view.settle();
    expect(view.added).toContain("head:https://connect.facebook.net/en_US/fbevents.js");
  });

  it("applies the choice OneTrust already holds before any tag starts", async () => {
    const { page, files } = build(settings);
    const view = visit({
      out: page("index.html", PAGE),
      files: files(),
      globals: { OnetrustActiveGroups: ",C0001,C0002,C0004," }
    });
    await view.settle();
    expect(view.added.map((entry) => entry.replace(/\?.*/, ""))).toEqual([
      "head:https://www.googletagmanager.com/gtag/js",
      "head:https://connect.facebook.net/en_US/fbevents.js"
    ]);
  });

  it("does not let opt-out's defaults start a tag the platform has declined", async () => {
    const { page, files } = build({ ...settings, consentMode: "opt-out" });
    const view = visit({
      out: page("index.html", PAGE),
      files: files(),
      globals: { OnetrustActiveGroups: ",C0001," }
    });
    await view.settle();
    expect(view.added).toEqual([]);
  });
});

describe("an idle tag", () => {
  const settings = {
    consentMode: "opt-out",
    consentPlatform: "onetrust",
    customTags: [{ id: "chat", src: "https://chat.example.com/w.js", when: "idle" }]
  };

  for (const idle of ["callback", "timer"] as const) {
    it(`waits for the consent platform's decline when it is started by the ${idle}`, async () => {
      const { page, files } = build(settings);
      const view = visit({
        out: page("index.html", PAGE),
        files: files(),
        globals: { OnetrustActiveGroups: ",C0001," },
        idle,
        slowImports: "consent-platform"
      });
      view.flush();
      await view.settle();
      view.flush();
      await view.settle();
      expect(view.added).toEqual([]);
    });

    it(`runs once the platform has applied a grant, started by the ${idle}`, async () => {
      const { page, files } = build(settings);
      const view = visit({
        out: page("index.html", PAGE),
        files: files(),
        globals: { OnetrustActiveGroups: ",C0001,C0004," },
        idle,
        slowImports: "consent-platform"
      });
      view.flush();
      await view.settle();
      view.flush();
      await view.settle();
      expect(view.added).toEqual(["head:https://chat.example.com/w.js"]);
    });
  }
});

describe("no tag runs on a host it is not for", () => {
  const settings = { ga4MeasurementId: "G-ABC1234567", consentMode: "opt-out" };
  const visitAt = async (hostname: string, extra: Record<string, unknown> = {}) => {
    const { page, files } = build({ ...settings, ...extra });
    const view = visit({ out: page("index.html", PAGE), files: files(), hostname });
    await view.settle();
    return view.added;
  };

  it("skips the editor's preview host, even when consent is granted by default", async () => {
    expect(await visitAt("www.example.com")).toHaveLength(1);
    expect(await visitAt("app.example.net")).toEqual([]);
    expect(await visitAt("app.example.net.")).toEqual([]);
    expect(await visitAt("docs.localhost")).toHaveLength(1);
  });

  it("runs only on the live hosts when they are named", async () => {
    const live = { liveHosts: ["www.example.com"] };
    expect(await visitAt("www.example.com", live)).toHaveLength(1);
    expect(await visitAt("www.example.com.", live)).toHaveLength(1);
    expect(await visitAt("d111.cdn.example.org", live)).toEqual([]);
  });
});

describe("custom tags in the page", () => {
  it("runs a scoped tag only on the pages the build listed it for, once its consent is granted", async () => {
    const { page, files } = build({
      consentMode: "opt-out",
      customTags: [
        {
          id: "promo",
          src: "https://promo.example.com/p.js",
          placement: "body-end",
          conditions: { include: { paths: ["/landing/*"] } }
        }
      ]
    });
    const onLanding = visit({ out: page("landing/a.html", PAGE), files: files() });
    const elsewhere = visit({ out: page("about.html", PAGE), files: files() });
    await onLanding.settle();
    await elsewhere.settle();
    expect(onLanding.added).toEqual(["body:https://promo.example.com/p.js"]);
    expect(elsewhere.added).toEqual([]);
  });
});

describe("noscript fallbacks", () => {
  const settings = {
    consentMode: "opt-out",
    gtmContainerId: "GTM-ABC1234",
    metaPixelId: "1234567890",
    ga4MeasurementId: "G-ABC1234567"
  };

  it("go at the start of the body for the platforms that have one, in opt-out mode", () => {
    const out = build(settings).page("index.html", PAGE);
    const body = out.indexOf("<body>") + "<body>".length;
    expect(out.slice(body)).toMatch(
      /^<noscript><iframe src="https:\/\/www\.googletagmanager\.com\/ns\.html\?id=GTM-ABC1234" height="0" width="0" style="display:none;visibility:hidden"><\/iframe><\/noscript>\n<noscript><img [^>]*src="https:\/\/www\.facebook\.com\/tr\?id=1234567890&amp;ev=PageView&amp;noscript=1"><\/noscript>\n<h1>/
    );
    expect(out.match(/<noscript>/g)).toHaveLength(2);
  });

  it("are not written in opt-in mode, where a visit without scripts has not agreed", () => {
    expect(build({ ...settings, consentMode: "opt-in" }).page("index.html", PAGE)).not.toContain(
      "<noscript>"
    );
  });

  it("follow the tag: gone when its id is cleared, or its conditions leave the page out", () => {
    const out = build({
      ...settings,
      metaPixelId: "",
      platformConditions: { gtm: { exclude: { paths: ["/checkout"] } } }
    });
    expect(out.page("index.html", PAGE)).toContain("ns.html?id=GTM-ABC1234");
    expect(out.page("index.html", PAGE)).not.toContain("facebook.com/tr");
    expect(out.page("checkout.html", PAGE)).not.toContain("<noscript>");
  });

  it("are not written where a host rule limits the tag, since only a browser with scripts can check it", () => {
    expect(
      build({ ...settings, liveHosts: ["www.example.com"] }).page("index.html", PAGE)
    ).not.toContain("<noscript>");
    expect(
      build({
        ...settings,
        platformConditions: { gtm: { include: { hosts: ["www.example.com"] } } }
      }).page("index.html", PAGE)
    ).toMatch(/<noscript><img/);
    expect(
      build({
        ...settings,
        platformConditions: { gtm: { include: { hosts: ["www.example.com"] } } }
      }).page("index.html", PAGE)
    ).not.toContain("ns.html");
  });

  it("go after an implicit body's head, and in the document when the page is a fragment", () => {
    const { page } = build(settings);
    const implicit = page("a.html", "<html><head></head><p>x</p></html>");
    expect(implicit.indexOf("islands.js")).toBeLessThan(implicit.indexOf("<noscript>"));
    expect(implicit.indexOf("<noscript>")).toBeLessThan(implicit.indexOf("<p>x</p>"));
    const fragment = page("b.html", "<p>x</p>");
    expect(fragment.match(/<noscript>/g)).toHaveLength(2);
    expect(fragment.match(/islands\.js/g)).toHaveLength(1);
  });
});
