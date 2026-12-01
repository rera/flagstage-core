/**
 * A bridge from a consent platform's banner to Flagstage's consent. It is
 * browser code, kept as the body of `function (win, consent) { ... }`:
 *
 * - `win` is the page's `window`. Read the platform's globals from it and
 *   listen for its events on it.
 * - `consent` is `flagstage.consent`. Call `consent.set({ functional,
 *   analytics, marketing })` with booleans each time the visitor's choice is
 *   known or changes. Leave `necessary` out, since it is always on.
 *
 * The platform's script may load before or after the adapter runs, so read its
 * state when the adapter starts and again on each event it sends. Do nothing,
 * and never throw, while the platform is not there.
 */
export type ConsentAdapter = {
  /** Lowercase letters, digits, and dashes. The Tags setting `consentPlatform` names it. */
  id: string;
  label: string;
  source: string;
};

const adapters = new Map<string, ConsentAdapter>();

/** Add an adapter, or replace one with the same id. */
export function registerConsentAdapter(adapter: ConsentAdapter): ConsentAdapter {
  if (!/^[a-z][a-z0-9-]*$/.test(adapter.id)) {
    throw new Error(`Consent adapter id "${adapter.id}" is not valid.`);
  }
  adapters.set(adapter.id, adapter);
  return adapter;
}

export function getConsentAdapter(id: string): ConsentAdapter | undefined {
  return adapters.get(id);
}

export function listConsentAdapters(): ConsentAdapter[] {
  return [...adapters.values()];
}

/** The module that runs an adapter in the loader. It starts at once, since a choice already made has to reach the tags first. */
export function adapterModuleSource(adapter: ConsentAdapter): string {
  return `export default function(_config,ctx){(function(win,consent){${adapter.source}\n})(window,ctx.consent)}\n`;
}

registerConsentAdapter({
  id: "onetrust",
  label: "OneTrust",
  source: `
var read = function () {
  var groups = win.OnetrustActiveGroups;
  if (typeof groups !== "string" || groups === "") return;
  var active = groups.split(",");
  consent.set({
    functional: active.indexOf("C0003") !== -1,
    analytics: active.indexOf("C0002") !== -1,
    marketing: active.indexOf("C0004") !== -1
  });
};
read();
win.addEventListener("OneTrustGroupsUpdated", read);`
});

registerConsentAdapter({
  id: "cookiebot",
  label: "Cookiebot",
  source: `
var read = function () {
  var state = win.Cookiebot && win.Cookiebot.consent;
  if (!state) return;
  consent.set({
    functional: state.preferences === true,
    analytics: state.statistics === true,
    marketing: state.marketing === true
  });
};
read();
["CookiebotOnConsentReady", "CookiebotOnAccept", "CookiebotOnDecline"].forEach(function (name) {
  win.addEventListener(name, read);
});`
});

registerConsentAdapter({
  id: "cookieyes",
  label: "CookieYes",
  source: `
var read = function () {
  if (typeof win.getCkyConsent !== "function") return;
  var state = win.getCkyConsent();
  var categories = state && state.categories;
  if (!categories) return;
  consent.set({
    functional: categories.functional === true,
    analytics: categories.analytics === true,
    marketing: categories.advertisement === true
  });
};
read();
win.document.addEventListener("cookieyes_banner_load", read);
win.document.addEventListener("cookieyes_consent_update", read);`
});

registerConsentAdapter({
  id: "tcf",
  label: "IAB TCF v2",
  source: `
var allowed = function (purposes, wanted) {
  return wanted.every(function (purpose) { return purposes[purpose] === true; });
};
var apply = function (data, ok) {
  if (!ok || !data || data.gdprApplies !== true) return;
  if (data.eventStatus !== "tcloaded" && data.eventStatus !== "useractioncomplete") return;
  var purposes = (data.purpose && data.purpose.consents) || {};
  consent.set({
    functional: allowed(purposes, [1]),
    analytics: allowed(purposes, [1, 7, 8]),
    marketing: allowed(purposes, [1, 2, 3, 4])
  });
};
var listen = function () { win.__tcfapi("addEventListener", 2, apply); };
if (typeof win.__tcfapi === "function") {
  listen();
} else {
  var tries = 0;
  var timer = win.setInterval(function () {
    tries += 1;
    if (typeof win.__tcfapi === "function") { win.clearInterval(timer); listen(); }
    else if (tries >= 40) win.clearInterval(timer);
  }, 250);
}`
});
