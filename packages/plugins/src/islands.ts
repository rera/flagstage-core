import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";

import { insertIntoDocument } from "./head";
import type { ClientModule, ConsentCategory, GeneratedFile, HostRule, Json } from "./types";

export const LOADER_PATH = "_flagstage/islands.js";
export const LOADER_URL = `/${LOADER_PATH}`;
export const SCOPE_META = "flagstage:scope";

export type IslandEntry = {
  id: string;
  src: string;
  consent: ConsentCategory;
  when: "load" | "idle" | "visible";
  selector?: string;
  hosts?: HostRule[];
  scoped?: boolean;
  config?: Json;
};

export type IslandsManifest = {
  v: 1;
  /** Categories granted before the visitor chooses. `necessary` is always on. */
  defaults: Partial<Record<ConsentCategory, boolean>>;
  modules: IslandEntry[];
};

/**
 * The one browser loader. It reads `window.__flagstageIslands`, which the
 * generated file sets above it. A module runs when its consent category is
 * granted, its host rules pass, its page lists it when it is scoped, and its
 * `when` is met. The visitor's choice is kept in
 * `localStorage` under `flagstage:consent`. A consent banner, or a
 * third-party consent tool, calls `flagstage.consent.set({ analytics: true })`.
 */
export const LOADER_SOURCE = `(function () {
  var manifest = window.__flagstageIslands;
  if (!manifest || window.flagstage && window.flagstage.consent) return;
  var KEY = "flagstage:consent";
  var stored = {};
  try { stored = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { stored = {}; }
  var started = {};
  var host = String(window.location && window.location.hostname || "").toLowerCase().replace(/\\.$/, "");
  var scope = null;
  function glob(pattern, text) {
    var parts = pattern.toLowerCase().split("*");
    if (parts.length === 1) return parts[0] === text;
    if (text.indexOf(parts[0]) !== 0) return false;
    var at = parts[0].length;
    for (var i = 1; i < parts.length - 1; i += 1) {
      var found = text.indexOf(parts[i], at);
      if (found === -1) return false;
      at = found + parts[i].length;
    }
    var last = parts[parts.length - 1];
    return text.length - last.length >= at && text.slice(text.length - last.length) === last;
  }
  function hostIn(list) {
    return list.some(function (pattern) { return glob(String(pattern), host); });
  }
  function onPage(id) {
    if (scope === null) {
      scope = {};
      var metas = document.querySelectorAll ? document.querySelectorAll('meta[name="${SCOPE_META}"]') : [];
      Array.prototype.forEach.call(metas, function (meta) {
        String(meta.getAttribute("content") || "").split(/\\s+/).forEach(function (name) {
          if (name) scope[name] = true;
        });
      });
    }
    return scope[id] === true;
  }
  function eligible(entry) {
    if (entry.scoped && !onPage(entry.id)) return false;
    return (entry.hosts || []).every(function (rule) {
      return (!rule.in || hostIn(rule.in)) && !(rule.out && hostIn(rule.out));
    });
  }
  function granted(category) {
    if (category === "necessary") return true;
    if (stored[category] === true) return true;
    if (stored[category] === false) return false;
    return manifest.defaults[category] === true;
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(stored)); } catch (e) {}
    try { document.dispatchEvent(new CustomEvent("flagstage:consent", { detail: api.get() })); } catch (e) {}
    schedule();
  }
  var api = {
    get: function () {
      var out = {};
      ["necessary", "functional", "analytics", "marketing"].forEach(function (c) { out[c] = granted(c); });
      return out;
    },
    set: function (choices) {
      Object.keys(choices || {}).forEach(function (c) {
        if (c !== "necessary") stored[c] = choices[c] === true;
      });
      save();
    },
    grant: function (category) { var o = {}; o[category] = true; api.set(o); },
    revoke: function (category) { var o = {}; o[category] = false; api.set(o); },
    has: function (category) { return granted(category); }
  };
  window.flagstage = window.flagstage || {};
  window.flagstage.consent = api;
  var loadQueue = [];
  var loading = false;
  var queued = {};
  function run(entry) {
    if (started[entry.id] || !granted(entry.consent) || !eligible(entry)) return Promise.resolve();
    started[entry.id] = true;
    return import(entry.src).then(function (mod) {
      if (!granted(entry.consent)) { started[entry.id] = false; return; }
      if (mod && typeof mod.default === "function") return mod.default(entry.config || {}, { consent: api });
    }).catch(function (error) { if (window.console) console.error("flagstage: module " + entry.id + " failed", error); });
  }
  function queue(entry) {
    if (started[entry.id] || queued[entry.id] || !granted(entry.consent) || !eligible(entry)) return;
    queued[entry.id] = true;
    loadQueue.push(entry);
    drain();
  }
  function drain() {
    if (loading) return;
    var entry = loadQueue.shift();
    if (!entry) return;
    delete queued[entry.id];
    loading = true;
    run(entry).then(function () {
      loading = false;
      drain();
    });
  }
  function whenVisible(entry) {
    var nodes = entry.selector ? document.querySelectorAll(entry.selector) : [];
    if (!nodes.length) return;
    if (!("IntersectionObserver" in window)) { run(entry); return; }
    var seen = new IntersectionObserver(function (items) {
      if (items.some(function (item) { return item.isIntersecting; })) { seen.disconnect(); run(entry); }
    });
    nodes.forEach(function (node) { seen.observe(node); });
  }
  function schedule() {
    manifest.modules.forEach(function (entry) {
      if (started[entry.id] || !granted(entry.consent) || !eligible(entry)) return;
      if (entry.when === "visible") whenVisible(entry);
      else if (entry.when === "idle") {
        if (window.requestIdleCallback) requestIdleCallback(function () { queue(entry); });
        else setTimeout(function () { queue(entry); }, 200);
      } else queue(entry);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", schedule);
  else schedule();
})();
`;

export type BuiltModule = { entry: IslandEntry; file: GeneratedFile };

const bundleCache = new Map<string, string>();

/**
 * Turn a plugin's client modules into files. A module with `source` is
 * written as given. A module with `entry` is bundled into one file when
 * `esbuild` is installed, and copied when the file has no imports. File
 * names carry a content hash, so a changed module has a new URL.
 */
export function buildClientModules(
  pluginId: string,
  modules: readonly ClientModule[]
): BuiltModule[] {
  const built: BuiltModule[] = [];
  for (const module of modules) {
    if (!/^[a-z][a-z0-9-]*$/.test(module.id)) {
      throw new Error(`Plugin "${pluginId}" client module id "${module.id}" is not valid.`);
    }
    const code = moduleCode(pluginId, module);
    const hash = createHash("sha256").update(code).digest("hex").slice(0, 10);
    const path = `_flagstage/m/${pluginId}/${module.id}.${hash}.js`;
    built.push({
      entry: {
        id: `${pluginId}/${module.id}`,
        src: `/${path}`,
        consent: module.consent,
        when: module.when ?? "load",
        ...(module.selector ? { selector: module.selector } : {}),
        ...(module.hosts && module.hosts.length > 0 ? { hosts: module.hosts } : {}),
        ...(module.scoped ? { scoped: true } : {}),
        ...(module.config !== undefined ? { config: module.config } : {})
      },
      file: { path, body: code, contentType: "text/javascript; charset=utf-8" }
    });
  }
  return built;
}

function moduleCode(pluginId: string, module: ClientModule): string {
  if (module.source !== undefined && module.entry !== undefined) {
    throw new Error(`Plugin "${pluginId}" client module "${module.id}" has both source and entry.`);
  }
  if (module.source !== undefined) return module.source;
  if (module.entry === undefined) {
    throw new Error(`Plugin "${pluginId}" client module "${module.id}" needs source or entry.`);
  }
  return bundleEntry(pluginId, module.id, module.entry);
}

function bundleEntry(pluginId: string, id: string, entry: string): string {
  let stamp: string;
  try {
    const info = statSync(entry);
    stamp = `${entry}:${info.mtimeMs}:${info.size}`;
  } catch {
    throw new Error(`Plugin "${pluginId}" client module "${id}": ${entry} was not found.`);
  }
  const cached = bundleCache.get(stamp);
  if (cached !== undefined) return cached;
  const esbuild = loadEsbuild();
  let code: string;
  if (esbuild) {
    const result = esbuild.buildSync({
      entryPoints: [entry],
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2020",
      minify: true,
      write: false,
      logLevel: "silent"
    });
    code = result.outputFiles[0]?.text ?? "";
  } else {
    code = readFileSync(entry, "utf8");
    if (/^\s*import\s|^\s*export\s[^;]*\sfrom\s|\bimport\s*\(/m.test(code)) {
      throw new Error(
        `Plugin "${pluginId}" client module "${id}" imports other files, and esbuild is not installed here. Install esbuild in the host, or bundle the module before you publish the plugin.`
      );
    }
  }
  bundleCache.set(stamp, code);
  return code;
}

type Esbuild = {
  buildSync(options: Record<string, unknown>): { outputFiles: Array<{ text: string }> };
};

/**
 * esbuild is optional: it is loaded by a name the bundler cannot see, so a
 * host that bundles this package (the web app) does not try to bundle it.
 */
function loadEsbuild(): Esbuild | null {
  const name = ["es", "build"].join("");
  try {
    const load = createRequire(/* turbopackIgnore: true */ import.meta.url);
    return load(/* turbopackIgnore: true */ /* webpackIgnore: true */ name) as Esbuild;
  } catch {
    return null;
  }
}

/** The loader file: the manifest, then the loader. */
export function loaderFile(
  entries: readonly IslandEntry[],
  defaults: IslandsManifest["defaults"]
): GeneratedFile {
  const manifest: IslandsManifest = { v: 1, defaults, modules: [...entries] };
  return {
    path: LOADER_PATH,
    body: `window.__flagstageIslands=${JSON.stringify(manifest).replaceAll("<", "\\u003c")};\n${LOADER_SOURCE}`,
    contentType: "text/javascript; charset=utf-8"
  };
}

/** Add the loader script to a page. A page that has it already is left alone. */
export function injectLoader(html: string): string {
  if (html.includes(LOADER_URL)) return html;
  const tag = `<script src="${LOADER_URL}" defer></script>`;
  return insertIntoDocument(html, tag);
}
