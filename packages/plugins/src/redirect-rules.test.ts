import { describe, expect, it } from "vitest";

import {
  detectPageMoves,
  formatRule,
  mergeRules,
  parseRedirectMap,
  parseRuleLine,
  parseRuleLines
} from "./redirect-rules";

describe("parseRuleLine", () => {
  it("reads from, to, and an optional status", () => {
    expect(parseRuleLine("/old /new")).toEqual({ from: "/old", to: "/new", status: 301 });
    expect(parseRuleLine("/old  /new  302")).toEqual({ from: "/old", to: "/new", status: 302 });
    expect(parseRuleLine("/old https://example.com/x 308")).toMatchObject({
      to: "https://example.com/x",
      status: 308
    });
  });

  it("reads a CSV row, with quotes, and a full address as the old path", () => {
    expect(parseRuleLine("/old,/new,301")).toEqual({ from: "/old", to: "/new", status: 301 });
    expect(parseRuleLine('"/a,b","/c",302')).toEqual({ from: "/a,b", to: "/c", status: 302 });
    expect(parseRuleLine("https://www.example.com/old?x=1,/new")).toMatchObject({
      from: "/old?x=1"
    });
  });

  it("reads a gone rule", () => {
    expect(parseRuleLine("/retired 410")).toEqual({ from: "/retired", to: "", status: 410 });
    expect(parseRuleLine("/retired,,410")).toEqual({ from: "/retired", to: "", status: 410 });
    expect(parseRuleLine("/retired - 410")).toEqual({ from: "/retired", to: "", status: 410 });
  });

  it("skips blanks, comments, and a header row", () => {
    for (const line of ["", "   ", "# note", "from,to,status", "source,destination"]) {
      expect(parseRuleLine(line)).toBeNull();
    }
  });

  it("explains what is wrong", () => {
    for (const line of [
      "old /new",
      "/old",
      "/old javascript:alert(1)",
      "/old //evil.example/x",
      "/old /new 404",
      "/same /same",
      "/a/* /b/$2",
      "/a /b/$1",
      "/a#frag /b",
      "/a/*/*/*/*/*/* /b",
      "/old 301"
    ]) {
      expect(typeof parseRuleLine(line), line).toBe("string");
    }
  });
});

describe("parseRedirectMap", () => {
  it("reads JSON as a list or as an object of old to new", () => {
    expect(
      parseRedirectMap(
        JSON.stringify([
          { from: "/a", to: "/b" },
          { source: "/c", destination: "/d", statusCode: 302 },
          { fromPath: "/e", toPath: "/f", code: 308 }
        ])
      ).rules
    ).toEqual([
      { from: "/a", to: "/b", status: 301 },
      { from: "/c", to: "/d", status: 302 },
      { from: "/e", to: "/f", status: 308 }
    ]);
    expect(parseRedirectMap('{"/a":"/b","/c/*":"/d/$1"}').rules).toHaveLength(2);
  });

  it("reads CSV with or without a header, and keeps the good rows", () => {
    const { rules, errors } = parseRedirectMap("\uFEFFfrom,to,status\n/a,/b,301\n/bad\n/c,/d\n");
    expect(rules.map((rule) => rule.from)).toEqual(["/a", "/c"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.line).toBe(3);
  });

  it("reports JSON that does not parse", () => {
    expect(parseRedirectMap("[{").errors[0]?.message).toMatch(/not valid JSON/);
  });
});

describe("mergeRules", () => {
  it("replaces a rule for the same address and keeps the rest", () => {
    expect(mergeRules(["/a /b", "/c /d"], [{ from: "/a", to: "/z", status: 301 }])).toEqual([
      "/c /d",
      "/a /z"
    ]);
  });

  it("points an older rule at the newest address, so a visitor takes one hop", () => {
    expect(mergeRules(["/a /b"], [{ from: "/b", to: "/c", status: 301 }])).toEqual([
      "/a /c",
      "/b /c"
    ]);
    expect(mergeRules(["/b /c"], [{ from: "/a", to: "/b", status: 301 }])).toEqual([
      "/b /c",
      "/a /c"
    ]);
  });

  it("drops a rule that would loop, and a rule from an address a page now has", () => {
    expect(mergeRules(["/a /b"], [{ from: "/b", to: "/a", status: 301 }])).toEqual(["/a /b"]);
    expect(mergeRules(["/old /new"], [], ["/old/"])).toEqual([]);
    expect(mergeRules([], [{ from: "/x", to: "/y", status: 301 }], ["/x"])).toEqual([]);
  });

  it("merges a map as large as the settings allow without stalling", () => {
    const existing = Array.from({ length: 25_000 }, (_, i) => `/kept-${i} /target-${i}`);
    const incoming = Array.from({ length: 25_000 }, (_, i) => ({
      from: `/target-${i}`,
      to: `/final-${i}`,
      status: 301 as const
    }));
    const started = Date.now();
    const merged = mergeRules(existing, incoming);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(merged).toHaveLength(50_000);
    expect(merged[0]).toBe("/kept-0 /final-0");
  });

  it("round-trips through the line format", () => {
    const lines = ["/a /b", "/c /d 302", "/e/* /f/$1 308", "/g 410"];
    const { rules, errors } = parseRuleLines(lines);
    expect(errors).toEqual([]);
    expect(rules.map(formatRule)).toEqual(lines);
  });
});

describe("detectPageMoves", () => {
  const page = (title: string, extra = "") =>
    `<html><head><title>${title}</title></head><body><h1>${title}</h1>${extra}</body></html>`;

  it("pairs a removed page with the added page that has the same bytes", () => {
    const html = page("About us", "<p>Same.</p>");
    expect(
      detectPageMoves([{ path: "about.html", html }], [{ path: "about-us/index.html", html }])
    ).toEqual([{ from: "/about.html", to: "/about-us/" }]);
  });

  it("pairs on the title or first heading when the body changed too", () => {
    expect(
      detectPageMoves(
        [{ path: "news/old/index.html", html: page("Big win", "<p>v1</p>") }],
        [{ path: "news/big-win/index.html", html: page("Big win", "<p>v2</p>") }]
      )
    ).toEqual([{ from: "/news/old/", to: "/news/big-win/" }]);
  });

  it("does not pair a deleted page with an unrelated new page", () => {
    expect(
      detectPageMoves(
        [{ path: "a.html", html: page("Alpha") }],
        [{ path: "b.html", html: page("Beta") }]
      )
    ).toEqual([]);
  });

  it("does not guess when two pages are candidates for each other", () => {
    expect(
      detectPageMoves(
        [{ path: "a.html", html: page("Same") }],
        [
          { path: "b.html", html: page("Same", "<p>1</p>") },
          { path: "c.html", html: page("Same", "<p>2</p>") }
        ]
      )
    ).toEqual([]);
  });
});
