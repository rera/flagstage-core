import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

import { afterEach, describe, expect, it } from "vitest";

import { LOADER_SOURCE, buildClientModules, injectLoader, loaderFile } from "./islands";

describe("injectLoader", () => {
  it("puts the script before </head>, else before </body>, else at the end, once", () => {
    const tag = '<script src="/_flagstage/islands.js" defer></script>';
    expect(injectLoader("<html><head><title>x</title></head><body></body></html>")).toContain(
      `${tag}\n</head>`
    );
    expect(injectLoader("<body>hi</body>")).toContain(`${tag}\n</body>`);
    expect(injectLoader("<p>fragment</p>").endsWith(tag)).toBe(true);
    const once = injectLoader("<head></head>");
    expect(injectLoader(once)).toBe(once);
  });

  it("goes before the head's real end tag, whatever a comment, script, or string holds", () => {
    const tag = '<script src="/_flagstage/islands.js" defer></script>';
    expect(
      injectLoader("<html><head><!-- </head> --><title>x</title></head><body></body></html>")
    ).toBe(`<html><head><!-- </head> --><title>x</title>${tag}\n</head><body></body></html>`);
    const inline = "<script>document.write('</head>')</script>";
    expect(injectLoader(`<head>${inline}</head><body></body>`)).toBe(
      `<head>${inline}${tag}\n</head><body></body>`
    );
    expect(injectLoader('<head><meta content="</head>"></head>')).toBe(
      `<head><meta content="</head>">${tag}\n</head>`
    );
  });

  it("finds an upper-case head, and a body when a comment holds the only </head>", () => {
    const tag = '<script src="/_flagstage/islands.js" defer></script>';
    expect(injectLoader("<HTML><HEAD></HEAD><BODY></BODY></HTML>")).toBe(
      `<HTML><HEAD>${tag}\n</HEAD><BODY></BODY></HTML>`
    );
    expect(injectLoader("<body><!-- </head> --><p>x</p></BODY>")).toBe(
      `<body><!-- </head> --><p>x</p>${tag}\n</BODY>`
    );
  });

  it("falls back to the body or the end of the page without a head, even with a </body> in a comment", () => {
    const tag = '<script src="/_flagstage/islands.js" defer></script>';
    expect(injectLoader("<body><!-- </body> -->x</body>")).toBe(
      `<body><!-- </body> -->x${tag}\n</body>`
    );
    expect(injectLoader("<p><!-- </head></body> --></p>")).toBe(
      `<p><!-- </head></body> --></p>\n${tag}`
    );
  });
});

describe("buildClientModules", () => {
  let dir = "";
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it("names a file by content hash, so a changed module has a new URL", () => {
    const one = buildClientModules("p", [
      { id: "m", source: "export default 1", consent: "analytics" }
    ]);
    const two = buildClientModules("p", [
      { id: "m", source: "export default 2", consent: "analytics" }
    ]);
    expect(one[0]?.file.path).not.toBe(two[0]?.file.path);
    expect(one[0]?.entry).toMatchObject({ id: "p/m", consent: "analytics", when: "load" });
  });

  it("bundles an entry with its imports into one self-contained file", () => {
    dir = mkdtempSync(join(tmpdir(), "flagstage-island-"));
    writeFileSync(join(dir, "dep.js"), "export const greeting = 'hello';\n");
    writeFileSync(
      join(dir, "entry.js"),
      "import { greeting } from './dep.js';\nexport default function () { window.__g = greeting; }\n"
    );
    const [built] = buildClientModules("p", [
      { id: "m", entry: join(dir, "entry.js"), consent: "functional" }
    ]);
    const code = String(built?.file.body);
    expect(code).toContain("hello");
    expect(code).not.toMatch(/from\s*["']\.\/dep/);
  });

  it("rejects a module with neither or both of source and entry, and a missing entry", () => {
    expect(() => buildClientModules("p", [{ id: "m", consent: "necessary" }])).toThrow(
      /source or entry/
    );
    expect(() =>
      buildClientModules("p", [{ id: "m", source: "x", entry: "/y.js", consent: "necessary" }])
    ).toThrow(/both/);
    expect(() =>
      buildClientModules("p", [{ id: "m", entry: "/does/not/exist.js", consent: "necessary" }])
    ).toThrow(/not found/);
    expect(() =>
      buildClientModules("p", [{ id: "Bad Id", source: "x", consent: "necessary" }])
    ).toThrow(/not valid/);
  });
});

type Win = Record<string, unknown> & {
  flagstage?: {
    consent: {
      set(c: object): void;
      get(): Record<string, boolean>;
      grant(c: string): void;
      revoke(c: string): void;
    };
  };
};

function runLoader(
  modules: unknown[],
  defaults: Record<string, boolean>,
  stored: Record<string, boolean> = {},
  idleCallbacks?: Array<() => void>,
  importModule?: (src: string) => Promise<{ default?: () => void }>
) {
  const imported: string[] = [];
  const store: Record<string, string> = Object.keys(stored).length
    ? { "flagstage:consent": JSON.stringify(stored) }
    : {};
  const events: string[] = [];
  const window: Win = {
    __flagstageIslands: { v: 1, defaults, modules },
    console,
    setTimeout: (fn: () => void) => {
      fn();
      return 0;
    }
  };
  if (idleCallbacks) {
    window.requestIdleCallback = (callback: () => void) => {
      idleCallbacks.push(callback);
      return 0;
    };
  }
  const document = {
    readyState: "complete",
    addEventListener: () => undefined,
    dispatchEvent: (event: { type: string }) => {
      events.push(event.type);
      return true;
    },
    querySelectorAll: () => []
  };
  const context = vm.createContext({
    window,
    document,
    CustomEvent: class {
      type: string;
      detail: unknown;
      constructor(type: string, init: { detail: unknown }) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    localStorage: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => {
        store[key] = value;
      }
    },
    console,
    setTimeout: window.setTimeout,
    requestIdleCallback: window.requestIdleCallback,
    import: undefined
  });
  const source = LOADER_SOURCE.replace(/\bimport\(entry\.src\)/, "__import(entry.src)");
  (context as Record<string, unknown>).__import = (src: string) => {
    imported.push(src);
    return importModule?.(src) ?? Promise.resolve({ default: () => undefined });
  };
  vm.runInContext(source, context);
  return { window, imported, store, events };
}

const mod = (id: string, consent: string, extra: object = {}) => ({
  id,
  src: `/_flagstage/m/${id}.js`,
  consent,
  when: "load",
  ...extra
});

describe("the loader", () => {
  it("runs necessary modules at once and holds the rest until consent", () => {
    const { imported, window } = runLoader(
      [mod("a", "necessary"), mod("b", "analytics"), mod("c", "marketing")],
      {}
    );
    expect(imported).toEqual(["/_flagstage/m/a.js"]);
    expect(window.flagstage?.consent.get()).toEqual({
      necessary: true,
      functional: false,
      analytics: false,
      marketing: false
    });
  });

  it("starts a module when its category is granted, keeps the choice, and starts it once", () => {
    const { imported, window, store, events } = runLoader([mod("b", "analytics")], {});
    window.flagstage?.consent.set({ analytics: true });
    window.flagstage?.consent.set({ analytics: true });
    expect(imported).toEqual(["/_flagstage/m/b.js"]);
    expect(JSON.parse(store["flagstage:consent"] ?? "{}")).toEqual({ analytics: true });
    expect(events).toContain("flagstage:consent");
  });

  it("reads an earlier choice, and a refusal beats the site default", () => {
    const granted = runLoader([mod("b", "analytics")], {}, { analytics: true });
    expect(granted.imported).toEqual(["/_flagstage/m/b.js"]);
    const refused = runLoader([mod("b", "analytics")], { analytics: true }, { analytics: false });
    expect(refused.imported).toEqual([]);
    const byDefault = runLoader([mod("b", "analytics")], { analytics: true });
    expect(byDefault.imported).toEqual(["/_flagstage/m/b.js"]);
  });

  it("does not start a deferred module after its consent is revoked", () => {
    const idleCallbacks: Array<() => void> = [];
    const { imported, window } = runLoader(
      [mod("b", "analytics", { when: "idle" })],
      {},
      {},
      idleCallbacks
    );
    window.flagstage?.consent.grant("analytics");
    expect(idleCallbacks).toHaveLength(1);
    window.flagstage?.consent.revoke("analytics");
    idleCallbacks[0]?.();
    expect(imported).toEqual([]);
  });

  it("does not execute a module whose import finishes after consent is revoked", async () => {
    let finishImport: ((module: { default: () => void }) => void) | undefined;
    const ran: string[] = [];
    const pending = new Promise<{ default: () => void }>((resolve) => {
      finishImport = resolve;
    });
    const { window } = runLoader(
      [mod("b", "analytics")],
      { analytics: true },
      {},
      undefined,
      () => pending
    );
    window.flagstage?.consent.revoke("analytics");
    finishImport?.({ default: () => void ran.push("b") });
    await pending;
    await Promise.resolve();
    expect(ran).toEqual([]);
  });

  it("runs load modules in manifest order even when imports resolve at different times", async () => {
    let finishFirst: ((module: { default?: () => void }) => void) | undefined;
    const ran: string[] = [];
    const first = new Promise<{ default?: () => void }>((resolve) => {
      finishFirst = resolve;
    });
    const { imported } = runLoader(
      [mod("first", "necessary"), mod("second", "necessary")],
      {},
      {},
      undefined,
      (src) =>
        src.endsWith("/first.js")
          ? first
          : Promise.resolve({ default: () => void ran.push("second") })
    );

    expect(imported).toEqual(["/_flagstage/m/first.js"]);
    finishFirst?.({ default: () => void ran.push("first") });
    await first;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(imported).toEqual(["/_flagstage/m/first.js", "/_flagstage/m/second.js"]);
    expect(ran).toEqual(["first", "second"]);
  });

  it("never lets a visitor switch off necessary", () => {
    const { window } = runLoader([], {});
    window.flagstage?.consent.revoke("necessary");
    expect(window.flagstage?.consent.get().necessary).toBe(true);
  });

  it("escapes < in the manifest so a config value cannot close the script", () => {
    const file = loaderFile(
      [{ id: "x/y", src: "/a.js", consent: "necessary", when: "load", config: "</script>" }],
      {}
    );
    expect(String(file.body)).not.toContain("</script>");
  });
});
