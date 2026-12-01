import { describe, expect, it } from "vitest";

import type { Claim } from "@flagstage/plugins";

import { discoverForImport } from "./discovery";
import { syncScripts } from "./sync-scripts";
import type { CapturedFile, ImportResult } from "./types";

const SOURCE = "https://www.example.com/";
const SYNC = '<script src="https://js.payments.example/v3/checkout.js"></script>';
const ASYNC = '<script async src="https://chat.vendor.example/widget.js"></script>';

const page = (path: string, head: string) => ({
  path,
  html: `<html><head>${head}</head><body><p>Hello</p></body></html>`
});

describe("syncScripts", () => {
  it("is one row for a script on many pages, naming the first page and how many more", () => {
    const rows = syncScripts(
      [page("b.html", SYNC), page("a.html", SYNC), page("c.html", `${SYNC}${SYNC}`)],
      [],
      SOURCE
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ page: "a.html", kind: "sync-script" });
    expect(rows[0]?.detail).toContain("https://js.payments.example/v3/checkout.js");
    expect(rows[0]?.detail).toContain("js.payments.example");
    expect(rows[0]?.detail).toContain("as it does on 2 more pages");
  });

  it("flags a script that loads a first-party file and also holds a loader the import cannot read", () => {
    const mixed =
      "<script>var s=document.createElement('script');s.src='/js/own.js';document.head.appendChild(s);!function(e,t,n){n=e.createElement(t);n.async=1;n.src=u+'px.js';e.head.appendChild(n)}(document,'script','https://px.vendor.example/');</script>";
    const rows = syncScripts([page("a.html", mixed)], [], SOURCE);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ page: "a.html", kind: "sync-script" });
    expect(rows[0]?.detail).toContain("px.vendor.example");
    const own =
      "<script>var s=document.createElement('script');s.src='/js/own.js';document.head.appendChild(s);var docs='https://docs.vendor.example/guide/';</script>";
    expect(syncScripts([page("a.html", own)], [], SOURCE)).toEqual([]);
  });

  it("leaves out a script another plugin took, and a script that does not run before consent", () => {
    const html = page("a.html", SYNC).html;
    const start = html.indexOf(SYNC);
    const taken: Claim = {
      plugin: "other",
      page: "a.html",
      confidence: 1,
      region: { kind: "range", start, end: start + SYNC.length }
    };
    expect(syncScripts([{ path: "a.html", html }], [taken], SOURCE)).toEqual([]);
    expect(syncScripts([page("a.html", ASYNC)], [], SOURCE)).toEqual([]);
    expect(syncScripts([page("a.html", SYNC)], [], undefined)).toEqual([]);
  });
});

describe("the import's fidelity report", () => {
  const files = (pages: Array<{ path: string; html: string }>): ImportResult => {
    const encoder = new TextEncoder();
    const captured: CapturedFile[] = pages.map((item) => ({
      path: item.path,
      body: encoder.encode(item.html),
      contentType: "text/html"
    }));
    return {
      pages: captured,
      assets: [],
      redirects: [],
      forms: [],
      report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
      stats: { pages: captured.length, assets: 0 }
    };
  };

  it("flags a third-party script that stays in the page and runs before consent, and not one that became a tag", () => {
    const out = discoverForImport(
      files([page("index.html", `${SYNC}${ASYNC}`), page("about.html", SYNC)]),
      { importer: "public", sourceUrl: SOURCE }
    );
    const rows = out.result.report.plugins.filter((row) => row.kind === "sync-script");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ page: "about.html" });
    const text = (path: string) =>
      new TextDecoder().decode(out.result.pages.find((item) => item.path === path)?.body);
    expect(text("index.html")).toContain("js.payments.example");
    expect(text("index.html")).not.toContain("chat.vendor.example");
  });
});
