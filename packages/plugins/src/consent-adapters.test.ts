import vm from "node:vm";

import { describe, expect, it } from "vitest";

import {
  adapterModuleSource,
  getConsentAdapter,
  listConsentAdapters,
  registerConsentAdapter
} from "./consent-adapters";

type Listener = (event?: unknown) => void;

class Target {
  private listeners = new Map<string, Listener[]>();
  addEventListener(name: string, listener: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  fire(name: string) {
    for (const listener of this.listeners.get(name) ?? []) listener();
  }
}

/** A page with a consent platform's globals stubbed in, and the consent calls the adapter made. */
function page(globals: Record<string, unknown> = {}) {
  const calls: Array<Record<string, boolean>> = [];
  const timers: Array<() => void> = [];
  const win = Object.assign(new Target(), {
    document: new Target(),
    setInterval: (tick: () => void) => timers.push(tick),
    clearInterval: () => timers.splice(0, timers.length),
    ...globals
  }) as unknown as Target & {
    document: Target;
    [key: string]: unknown;
  };
  const consent = { set: (choices: Record<string, boolean>) => void calls.push(choices) };
  return { win, consent, calls, timers };
}

const run = (id: string, env: ReturnType<typeof page>) => {
  new Function("win", "consent", getConsentAdapter(id)?.source ?? "")(env.win, env.consent);
};

describe("the adapter registry", () => {
  it("has OneTrust, Cookiebot, CookieYes, and TCF built in", () => {
    expect(listConsentAdapters().map((adapter) => adapter.id)).toEqual(
      expect.arrayContaining(["onetrust", "cookiebot", "cookieyes", "tcf"])
    );
  });

  it("takes an adapter of a site's own, and refuses an id that is not plain", () => {
    registerConsentAdapter({ id: "acme-cmp", label: "Acme", source: "consent.set({});" });
    expect(getConsentAdapter("acme-cmp")?.label).toBe("Acme");
    expect(() => registerConsentAdapter({ id: "Bad Id", label: "x", source: "" })).toThrow(
      /not valid/
    );
  });

  it("wraps an adapter in a module that gets the window and the loader's consent", () => {
    const calls: unknown[] = [];
    const window = Object.assign(new Target(), { OnetrustActiveGroups: ",C0001,C0002," });
    const source = adapterModuleSource(getConsentAdapter("onetrust")!).replace(
      "export default",
      "("
    );
    const context = vm.createContext({ window });
    const module = vm.runInContext(`${source.trimEnd()})`, context) as (
      config: object,
      ctx: object
    ) => void;
    module({}, { consent: { set: (choices: unknown) => calls.push(choices) } });
    expect(calls).toEqual([{ functional: false, analytics: true, marketing: false }]);
  });
});

describe("the OneTrust adapter", () => {
  it("maps C0003, C0002, and C0004, from the groups already active", () => {
    const env = page({ OnetrustActiveGroups: ",C0001,C0002,C0003," });
    run("onetrust", env);
    expect(env.calls).toEqual([{ functional: true, analytics: true, marketing: false }]);
  });

  it("follows the visitor's change", () => {
    const env = page({ OnetrustActiveGroups: ",C0001," });
    run("onetrust", env);
    env.win.OnetrustActiveGroups = ",C0001,C0002,C0004,";
    env.win.fire("OneTrustGroupsUpdated");
    expect(env.calls).toEqual([
      { functional: false, analytics: false, marketing: false },
      { functional: false, analytics: true, marketing: true }
    ]);
  });

  it("says nothing until OneTrust has loaded, then reads it on its first event", () => {
    const env = page();
    run("onetrust", env);
    expect(env.calls).toEqual([]);
    env.win.OnetrustActiveGroups = ",C0001,C0004,";
    env.win.fire("OneTrustGroupsUpdated");
    expect(env.calls).toEqual([{ functional: false, analytics: false, marketing: true }]);
  });
});

describe("the Cookiebot adapter", () => {
  it("maps preferences, statistics, and marketing", () => {
    const env = page({
      Cookiebot: {
        consent: { necessary: true, preferences: true, statistics: false, marketing: true }
      }
    });
    run("cookiebot", env);
    expect(env.calls).toEqual([{ functional: true, analytics: false, marketing: true }]);
  });

  it("reads again on accept, decline, and ready, and waits while Cookiebot is absent", () => {
    const env = page();
    run("cookiebot", env);
    env.win.fire("CookiebotOnConsentReady");
    expect(env.calls).toEqual([]);
    env.win.Cookiebot = { consent: { preferences: false, statistics: true, marketing: true } };
    env.win.fire("CookiebotOnAccept");
    (env.win.Cookiebot as { consent: Record<string, boolean> }).consent = {
      preferences: false,
      statistics: false,
      marketing: false
    };
    env.win.fire("CookiebotOnDecline");
    expect(env.calls).toEqual([
      { functional: false, analytics: true, marketing: true },
      { functional: false, analytics: false, marketing: false }
    ]);
  });
});

describe("the CookieYes adapter", () => {
  it("maps functional, analytics, and advertisement, and ignores performance", () => {
    const env = page({
      getCkyConsent: () => ({
        categories: {
          necessary: true,
          functional: true,
          analytics: true,
          performance: true,
          advertisement: false
        }
      })
    });
    run("cookieyes", env);
    expect(env.calls).toEqual([{ functional: true, analytics: true, marketing: false }]);
  });

  it("reads when the banner loads and when the visitor updates, on the document", () => {
    const env = page();
    run("cookieyes", env);
    env.win.document.fire("cookieyes_banner_load");
    expect(env.calls).toEqual([]);
    let advertisement = false;
    env.win.getCkyConsent = () => ({
      categories: { functional: false, analytics: false, advertisement }
    });
    env.win.document.fire("cookieyes_banner_load");
    advertisement = true;
    env.win.document.fire("cookieyes_consent_update");
    expect(env.calls).toEqual([
      { functional: false, analytics: false, marketing: false },
      { functional: false, analytics: false, marketing: true }
    ]);
  });
});

describe("the TCF adapter", () => {
  type Callback = (data: unknown, ok: boolean) => void;
  const tcf = () => {
    const callbacks: Callback[] = [];
    const api = (command: string, version: number, callback: Callback) => {
      expect([command, version]).toEqual(["addEventListener", 2]);
      callbacks.push(callback);
    };
    return { api, callbacks };
  };
  const data = (eventStatus: string, consents: number[], gdprApplies = true) => ({
    gdprApplies,
    eventStatus,
    purpose: { consents: Object.fromEntries(consents.map((purpose) => [purpose, true])) }
  });

  it("maps purposes: 1 is functional, 1 7 8 analytics, 1 2 3 4 marketing", () => {
    const { api, callbacks } = tcf();
    const env = page({ __tcfapi: api });
    run("tcf", env);
    callbacks[0]?.(data("tcloaded", [1]), true);
    callbacks[0]?.(data("useractioncomplete", [1, 7, 8]), true);
    callbacks[0]?.(data("useractioncomplete", [1, 2, 3, 4, 7, 8]), true);
    callbacks[0]?.(data("useractioncomplete", [7, 8, 2, 3, 4]), true);
    expect(env.calls).toEqual([
      { functional: true, analytics: false, marketing: false },
      { functional: true, analytics: true, marketing: false },
      { functional: true, analytics: true, marketing: true },
      { functional: false, analytics: false, marketing: false }
    ]);
  });

  it("ignores a banner on screen, a failed call, and a visitor GDPR does not cover", () => {
    const { api, callbacks } = tcf();
    const env = page({ __tcfapi: api });
    run("tcf", env);
    callbacks[0]?.(data("cmpuishown", [1, 2, 3, 4, 7, 8]), true);
    callbacks[0]?.(data("tcloaded", [1, 2, 3, 4, 7, 8]), false);
    callbacks[0]?.(data("tcloaded", [], false), true);
    expect(env.calls).toEqual([]);
  });

  it("waits for __tcfapi to appear, and gives up after ten seconds", () => {
    const early = tcf();
    const env = page();
    run("tcf", env);
    expect(env.timers).toHaveLength(1);
    env.win.__tcfapi = early.api;
    env.timers[0]?.();
    expect(early.callbacks).toHaveLength(1);

    const absent = page();
    let cleared = 0;
    absent.win.clearInterval = () => void (cleared += 1);
    run("tcf", absent);
    for (let tick = 0; tick < 39; tick += 1) absent.timers[0]?.();
    expect(cleared).toBe(0);
    absent.timers[0]?.();
    expect(cleared).toBe(1);
    expect(absent.calls).toEqual([]);
  });
});
